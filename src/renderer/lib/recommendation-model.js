// src/renderer/lib/recommendation-model.js — the pure model behind the
// Recommendations page's grouped layout.
//
// Plugins with the `recommendations` capability answer getRecommendations with
// sections of typed items (docs/architecture/plugins.md, "Recommendations").
// This module normalizes those answers into one display model: five sections
// by item type (Songs, Albums, Artists, Playlists, Friends), each ONE row
// (a subsection, kept as a one-element list so every reader walks the same
// shape), except Albums and Playlists, which can be several category rows:
//
//   - a type's row (key type:<type>) blends every provider's items of that
//     type, untitled and titled sections alike, interleaved round-robin by
//     provider with Shuffleupagus last and deduplicated per type; each merged
//     item records every provider that sent it in `sourceIds` so the page can
//     filter by source. A provider's section titles are not shown;
//   - weekly playlists (items carrying `weekly`) lead Playlists, Exploration
//     before Jams, newest week of each only;
//   - Albums and Playlists split into one row per category present (keys
//     albums:<category> and playlists:<category>, in that type's
//     CATEGORY_TABLES order, each item once on the page); with one category
//     each stays its single type:<type> row;
//   - Friends is one blended row built from the providers' similar users.
//
// Filtering is NOT done here: filterRowBySource is applied at render so
// picking a source never re-merges or refetches.
//
// Pure on purpose: loadable under plain Node (globalThis, not window) and
// unit-tested (tests/renderer/recommendation-model.test.js). The renderer
// state and effects live in app.js; the LLM (Shuffleupagus) section shape is
// built here too so the merge treats it like any other provider.

const { trackSlug, slug } = require('./track-slug');

const RECOMMENDATION_TYPES = ['artist', 'album', 'song', 'playlist'];

// The blocklist pick for a recommendation item (recommendation-blocklist.js
// isBlocked shape): an artist item is its artist, a song/album item is its
// artist + title, a playlist is itself.
function blockedItemPick(item) {
  if (!item) return null;
  if (item.type === 'artist') return { artist: item.name };
  if (item.type === 'song' || item.type === 'album') {
    return { artist: item.artist || item.name, title: item.name };
  }
  return null;
}

// Category tables, one per item type that has category rows, each in page
// order. `artist` has no fixed title: its row title is built from the seed
// artists by artistRowTitle. `other` is the fallback categoryFor returns,
// never a value a plugin sends. The same id can carry a different title per
// type (`personal` is "Made for you" on playlists, "Based on your listening"
// on albums).
const PLAYLIST_CATEGORIES = [
  { id: 'personal', title: 'Made for you' },
  { id: 'artist', title: null },
  { id: 'editorial', title: 'From the editors' },
  { id: 'community', title: 'From other listeners' },
  { id: 'other', title: 'More playlists' }
];
// `new` is valid on albums only (Amazon Music's New Releases for You).
const ALBUM_CATEGORIES = [
  { id: 'new', title: 'New for you' },
  { id: 'personal', title: 'Based on your listening' },
  { id: 'artist', title: null },
  { id: 'editorial', title: 'From the editors' },
  { id: 'other', title: 'More albums' }
];
const CATEGORY_TABLES = { playlist: PLAYLIST_CATEGORIES, album: ALBUM_CATEGORIES };

// The ids a plugin may send for a type: its table's, minus the `other`
// fallback. A type with no table has none.
const VALID_CATEGORIES = Object.fromEntries(Object.entries(CATEGORY_TABLES)
  .map(([type, table]) => [type, table.map(c => c.id).filter(id => id !== 'other')]));
const validCategoryFor = (type, v) => (
  Object.prototype.hasOwnProperty.call(VALID_CATEGORIES, type) && VALID_CATEGORIES[type].includes(v) ? v : null
);
// Valid for any type: what a section's own category may be.
const validAnyCategory = (v) => (
  Object.keys(VALID_CATEGORIES).some(type => validCategoryFor(type, v)) ? v : null
);

// Which category row an item of `type` belongs in: for playlists a weekly
// playlist is personal; then the item's own category, then its section's,
// each only when valid for the type, else 'other'. Null for a type with no
// category table.
function categoryFor(type, item, sectionCategory) {
  if (!Object.prototype.hasOwnProperty.call(CATEGORY_TABLES, type)) return null;
  if (type === 'playlist' && item && item.weekly) return 'personal';
  return validCategoryFor(type, item && item.category) || validCategoryFor(type, sectionCategory) || 'other';
}

function playlistCategory(item, sectionCategory) {
  return categoryFor('playlist', item, sectionCategory);
}

// Title of the artist row: "Because you like A, B and C", up to three names.
function artistRowTitle(seeds) {
  const seen = new Set();
  const names = [];
  for (const raw of Array.isArray(seeds) ? seeds : []) {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    names.push(name);
  }
  if (names.length === 0) return 'Because of artists you like';
  if (names.length === 1) return `Because you like ${names[0]}`;
  if (names.length === 2) return `Because you like ${names[0]} and ${names[1]}`;
  if (names.length === 3) return `Because you like ${names[0]}, ${names[1]} and ${names[2]}`;
  return `Because you like ${names.slice(0, 3).join(', ')} and more`;
}

// A row's title over the items showing: the artist row names only their
// artists, so a source picked in the filter bar never leaves it naming another
// source's. Every other row keeps its own title.
function rowTitle(sub, items) {
  return sub.category === 'artist' ? artistRowTitle((items || []).map(i => i.seedArtist)) : sub.title;
}

// Per-type dedupe key: two providers recommending the same thing is one row.
function recommendationItemKey(item) {
  if (!item) return '';
  const norm = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '');
  if (item.type === 'song' || item.type === 'album') return `${norm(item.artist)}|${norm(item.name)}`;
  if (item.type === 'playlist') {
    if (item.url) return `url:${norm(item.url)}`;
    // Weekly playlists have no URL and their names repeat ("This Week" is
    // both Exploration's and Jams' current week): their own id is the key.
    if (item.weekly && item.weekly.id) return `weekly:${item.weekly.id}`;
    return `name:${norm(item.name)}`;
  }
  return norm(item.name); // artist
}

// One provider item, normalized. Everything the UI needs is optional except
// the type and a name; songs additionally carry a track-shaped object so they
// resolve through the shared scheduler like every other track list (the track
// id is the trackSlug of artist+title, the id every no-album context uses).
function normalizeRecommendationItem(raw, resolverId) {
  if (!raw || typeof raw !== 'object') return null;
  const type = String(raw.type || '');
  if (!RECOMMENDATION_TYPES.includes(type)) return null;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) return null;
  const artist = typeof raw.artist === 'string' ? raw.artist.trim() : '';
  const item = {
    type,
    // A song's fallback id is the trackSlug of artist+title — the id every
    // no-album track context keys session state (trackSources, the queue) on,
    // so an unnamed song shares its resolution with the rest of the app.
    id: typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : (type === 'song' ? trackSlug(artist, name) : `${type}:${recommendationItemKey({ type, name, artist })}`),
    name,
    resolverId: resolverId || null
  };
  if (artist && (type === 'song' || type === 'album')) item.artist = artist;
  if (typeof raw.imageUrl === 'string' && raw.imageUrl.trim()) item.imageUrl = raw.imageUrl.trim();
  if (typeof raw.url === 'string' && raw.url.trim()) item.url = raw.url.trim();
  if (typeof raw.reason === 'string' && raw.reason.trim()) item.reason = raw.reason.trim();
  // An album's release date when the provider knows it ('YYYY', 'YYYY-MM' or
  // 'YYYY-MM-DD'; Apple Music sends it): the "Coming <date>" badge uses it
  // instead of looking the album up on MusicBrainz. Anything else is dropped.
  if (type === 'album' && typeof raw.releaseDate === 'string' && /^\d{4}(-\d{2}(-\d{2})?)?$/.test(raw.releaseDate.trim().slice(0, 10))) {
    item.releaseDate = raw.releaseDate.trim().slice(0, 10);
  }
  // Optional stable ids a provider already knows — a song's recording MBID
  // (ListenBrainz), an ISRC where a provider has one. Carried on the item and
  // copied onto the track, so MBID enrichment doesn't re-ask the mapper and
  // pickTrackMatch's exact-MBID tier can fire without a lookup.
  if (typeof raw.mbid === 'string' && raw.mbid.trim()) item.mbid = raw.mbid.trim();
  if (typeof raw.isrc === 'string' && raw.isrc.trim()) item.isrc = raw.isrc.trim();
  // A weekly playlist (ListenBrainz Weekly Jams / Exploration) carries what the
  // existing weekly path needs to open and play it. Recognized by this field,
  // never by provider name; a malformed value is dropped, not half-kept.
  const w = raw.weekly;
  if (type === 'playlist' && w && typeof w === 'object'
    && typeof w.id === 'string' && w.id
    && (w.contextType === 'weekly-jam' || w.contextType === 'weekly-exploration')
    && typeof w.label === 'string' && typeof w.weekLabel === 'string') {
    item.weekly = { id: w.id, contextType: w.contextType, label: w.label, weekLabel: w.weekLabel };
    if (typeof w.date === 'string') item.weekly.date = w.date;
  }
  if (validCategoryFor(type, raw.category)) item.category = raw.category;
  if (type === 'song') {
    if (raw.duration && Number.isFinite(Number(raw.duration))) item.duration = Number(raw.duration);
    // The track object every shared path (resolution scheduler, play, queue)
    // expects. Same id as the item so the two never disagree.
    item.track = {
      id: item.id,
      title: item.name,
      artist: item.artist || '',
      duration: item.duration || null,
      sources: {}
    };
    if (item.mbid) item.track.mbid = item.mbid;
    if (item.isrc) item.track.isrc = item.isrc;
  }
  return item;
}

// One provider's getRecommendations answer, normalized: sections with
// normalized items, empty sections dropped. `raw` is the provider's
// { sections } (a bare array is tolerated). Titles are trimmed; a section
// with no title is the generic-bucket shape.
function normalizeRecommendationSections(raw, { resolverId, resolverName } = {}) {
  const rawSections = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.sections) ? raw.sections : []);
  const sections = [];
  for (const rawSection of rawSections) {
    if (!rawSection || typeof rawSection !== 'object' || !Array.isArray(rawSection.items)) continue;
    const items = [];
    for (const rawItem of rawSection.items) {
      const item = normalizeRecommendationItem(rawItem, resolverId);
      if (item) items.push(item);
    }
    if (items.length === 0) continue;
    const section = { items };
    if (typeof rawSection.id === 'string' && rawSection.id.trim()) section.id = rawSection.id.trim();
    if (typeof rawSection.title === 'string' && rawSection.title.trim()) section.title = rawSection.title.trim();
    if (typeof rawSection.description === 'string' && rawSection.description.trim()) section.description = rawSection.description.trim();
    const category = validAnyCategory(rawSection.category);
    if (category) section.category = category;
    if (category === 'artist' && typeof rawSection.seedArtist === 'string' && rawSection.seedArtist.trim()) {
      section.seedArtist = rawSection.seedArtist.trim();
    }
    // A provider that pre-fetches a section's first page (Amazon's synthesized
    // "Playlists for You") carries its continuation cursor on the section, so
    // the page's first "Load more" starts from it.
    if (rawSection.nextCursor != null && typeof rawSection.nextCursor !== 'object') section.nextCursor = String(rawSection.nextCursor);
    sections.push(section);
  }
  return { resolverId: resolverId || null, resolverName: resolverName || null, sections };
}

// Artists derived from recommended songs: the unique artist names, in first
// appearance order. The pre-sectioning page showed exactly this set as its
// Artists tab; the generic Artists bucket keeps it when a provider sends
// songs without artist items.
function deriveArtistsFromSongs(items) {
  const seen = new Set();
  const artists = [];
  for (const item of items || []) {
    if (!item || item.type !== 'song' || !item.artist) continue;
    const key = item.artist.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    artists.push({
      type: 'artist',
      id: slug(item.artist),
      name: item.artist,
      derived: true,
      resolverId: item.resolverId || null
    });
  }
  return artists;
}

function dedupeItems(items) {
  const seen = new Set();
  const out = [];
  for (const item of items || []) {
    const key = `${item.type}:${recommendationItemKey(item)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

const TYPE_SECTIONS = [
  { type: 'song', title: 'Tracks' },
  { type: 'album', title: 'Albums' },
  { type: 'artist', title: 'Artists' },
  { type: 'playlist', title: 'Playlists' },
  { type: 'friend', title: 'Listeners' }
];

const WEEKLY_RANK = { 'weekly-exploration': 0, 'weekly-jam': 1 };

// Each category's position in its type's table:
// { playlist: { id: index }, album: { id: index } }.
const CATEGORY_RANK = Object.fromEntries(Object.entries(CATEGORY_TABLES)
  .map(([type, table]) => [type, Object.fromEntries(table.map((c, i) => [c.id, i]))]));

// Dedupe several providers' lists of ONE type: the first provider in priority
// order owns an item's position and fields; later providers sending the same
// thing add their id to sourceIds. A later Shuffleupagus reason is copied when
// the kept item has none, so the AI's "why" survives the merge. When both
// copies of a playlist or album carry a category, the kept one takes whichever
// comes first in its type's CATEGORY_RANK (with that copy's seedArtist).
// Returns one owned list per input list (so the caller can interleave them).
// The key carries the type, as dedupeItems' does: a mixed titled section can
// hold an album and its same-named title track, and both must survive.
// An item is also matched by its id (`${type}:${id}`): the id is the card's
// React key, and a provider can send one id (an ASIN, an MBID) under "A" in
// one section and "A, B" in another, whose name keys differ (2026-11). Only a
// provider's own id counts: the fallback id normalizeRecommendationItem makes
// from the name ignores a playlist's url and weekly id, so two playlists the
// name key keeps apart can share it.
function providerIdKey(item) {
  if (!item.id) return null;
  const fallback = item.type === 'song'
    ? trackSlug(item.artist || '', item.name)
    : `${item.type}:${recommendationItemKey({ type: item.type, name: item.name, artist: item.artist })}`;
  return item.id === fallback ? null : `${item.type}:${item.id}`;
}

function mergeOwned(lists) {
  const kept = new Map();
  const keptById = new Map();
  return lists.map((list) => {
    const owned = [];
    for (const item of list) {
      const key = `${item.type}:${recommendationItemKey(item)}`;
      const idKey = providerIdKey(item);
      const existing = kept.get(key) || (idKey && keptById.get(idKey));
      if (!existing) {
        const copy = { ...item, sourceIds: [item.resolverId] };
        kept.set(key, copy);
        if (idKey) keptById.set(idKey, copy);
        owned.push(copy);
        continue;
      }
      // Either key of a merged copy finds the kept item from now on.
      if (!kept.has(key)) kept.set(key, existing);
      if (idKey && !keptById.has(idKey)) keptById.set(idKey, existing);
      if (item.resolverId && !existing.sourceIds.includes(item.resolverId)) existing.sourceIds.push(item.resolverId);
      if (!existing.reason && item.reason && item.resolverId === 'shuffleupagus') existing.reason = item.reason;
      const rank = CATEGORY_RANK[item.type];
      if (rank && existing.category && item.category && rank[item.category] < rank[existing.category]) {
        existing.category = item.category;
        if (item.seedArtist) existing.seedArtist = item.seedArtist;
        else delete existing.seedArtist;
      }
    }
    return owned;
  });
}

// One item per list per round, in list order.
function interleave(lists) {
  const out = [];
  const longest = Math.max(0, ...lists.map(l => l.length));
  for (let i = 0; i < longest; i++) {
    for (const list of lists) if (i < list.length) out.push(list[i]);
  }
  return out;
}

// The artist row's items with its artists taking turns, in order of first
// appearance, so one card row shows several of them and the title's names are
// the first cards' artists. The blend alone can't: it runs before the rows are
// split, so a provider whose other albums come first leaves another provider's
// one artist alone at the front. Items with no seed artist share one turn.
// Items not in `firstPages` (a loaded page's) stay after them, in order.
function byArtistTurns(items, firstPages) {
  const bySeed = new Map();
  for (const item of items) {
    if (!firstPages.has(item)) continue;
    const seed = (item.seedArtist || '').toLowerCase();
    if (!bySeed.has(seed)) bySeed.set(seed, []);
    bySeed.get(seed).push(item);
  }
  return [...interleave([...bySeed.values()]), ...items.filter(item => !firstPages.has(item))];
}

function subsection(fields) {
  return {
    key: fields.key,
    type: fields.type,
    // An album or playlist category row's category id; null on every other
    // row, including the single "Albums" and "Playlists" rows.
    category: fields.category || null,
    title: fields.title || null,
    description: fields.description || null,
    blended: !!fields.blended,
    sources: fields.sources || [],
    resolverId: fields.resolverId || null,
    resolverName: fields.resolverName || null,
    sectionId: fields.sectionId || null,
    pagingKey: fields.pagingKey || null,
    canLoadMore: !!fields.canLoadMore,
    nextCursor: fields.nextCursor || null,
    pageable: fields.pageable || [],
    items: fields.items
  };
}

// The providers with at least one item in `items`'s sourceIds, in `order`.
function sourcesFor(items, order, names) {
  const present = new Set();
  for (const item of items) for (const id of item.sourceIds || []) present.add(id);
  return order.filter(id => present.has(id)).map(id => ({ id, name: names[id] || id }));
}

// The page: five sections by type, each ONE blended row (key type:<type>)
// of every provider's items of that type, per the header comment; Albums and
// Playlists may instead be category rows (categoryRows).
//
//   providers              normalizeRecommendationSections results, in the
//                          order the page should show them
//   shuffleupagus          the shuffleupagusSection result, or null
//   expandedSections       { [pagingKey]: { items, nextCursor, exhausted } } —
//                          items a "load more" already fetched for a provider
//                          section, so a re-merge keeps them and the cursor
//   expandableResolverIds  resolvers that implement expandRecommendationSection;
//                          only their titled sections with an id page on
//   similarUsers is
//   [{ resolverId, resolverName, users: [{ username, similarity, avatarUrl? }] }];
//   exclude is { friendKeys, selfKeys }, Sets of `service:username-lowercased`.
//   excludePlaylistIds     a Set of playlist ids the page leaves out: Home's
//                          history mixes (getHistoryMixes). An older plugin
//                          still returns some of them from getRecommendations
//                          (for older apps), and they are play history, not
//                          recommendations.
//
// A row's `pageable` lists the provider sections that can still page items
// of its type ({ resolverId, resolverName, sectionId, title, category,
// pagingKey, nextCursor }; `category` is the section's, or null); opening the
// row pages each of them. An album or playlist category row lists the
// sections whose items of its type fall in its category, so a section feeding
// two rows is in both, with one pagingKey. Paged items append
// AFTER the blended first pages, in provider order, so a page landing never
// moves a card already on screen.
function buildRecommendationPage({ providers, shuffleupagus, expandedSections, expandableResolverIds, similarUsers, exclude, excludePlaylistIds } = {}) {
  const names = {};
  const order = [];
  const addProvider = (id, name) => {
    if (!id || order.includes(id)) return;
    order.push(id);
    names[id] = name || id;
  };
  const emptyByType = () => ({ artist: [], song: [], album: [], playlist: [] });

  // Per provider (in order): its items by type, untitled first and then its
  // titled sections in order; the items its sections' extra pages brought;
  // and the sections that can page on. Derived artists come from THAT
  // provider's untitled songs and keep it as their source.
  const base = []; // [{ id, byType }]
  const extra = []; // [{ id, byType }]
  const pageable = emptyByType();
  // The pageable entries again, per type and category row
  // ({ playlist: { personal: [...] }, album: { new: [...] } }): a section is
  // in every row its items of that type (first page or paged) fall into.
  const pageableByCategory = Object.fromEntries(Object.entries(CATEGORY_TABLES)
    .map(([type, table]) => [type, Object.fromEntries(table.map(c => [c.id, []]))]));
  const expandable = new Set(expandableResolverIds || []);

  // Each album's and playlist's category row, decided once: a shallow copy
  // carrying `category` (and, for artist rows, its section's seedArtist).
  // Types with no category table pass through. The provider items come from
  // the page's cache and are re-merged on every update, so they are never
  // stamped in place.
  const stamp = (item, section) => {
    const category = categoryFor(item.type, item, section && section.category);
    if (!category) return item;
    const out = { ...item, category };
    if (category === 'artist' && section && section.seedArtist) out.seedArtist = section.seedArtist;
    return out;
  };

  for (const provider of providers || []) {
    if (!provider) continue;
    addProvider(provider.resolverId, provider.resolverName);
    const byType = emptyByType();
    const extraByType = emptyByType();
    const untitledSongs = [];
    for (const section of provider.sections || []) {
      const items = (section.items || []).map(item => stamp(item, section));
      for (const item of items) if (byType[item.type]) byType[item.type].push(item);
      if (!section.title) {
        for (const item of items) if (item.type === 'song') untitledSongs.push(item);
        continue;
      }
      const pagingId = section.id || section.title;
      const pagingKey = `${provider.resolverId}|${pagingId}`;
      const expansion = (expandedSections || {})[pagingKey] || null;
      // Items a "load more" fetched arrive raw; normalize them with the
      // section's provider identity.
      const fetched = (expansion && Array.isArray(expansion.items) ? expansion.items : [])
        .map(raw => normalizeRecommendationItem(raw, provider.resolverId))
        .filter(Boolean)
        .map(item => stamp(item, section));
      for (const item of fetched) if (extraByType[item.type]) extraByType[item.type].push(item);
      if (!section.id || !expandable.has(provider.resolverId) || (expansion && expansion.exhausted)) continue;
      const entry = {
        resolverId: provider.resolverId,
        resolverName: provider.resolverName || provider.resolverId,
        sectionId: section.id,
        title: section.title,
        // The section's category if valid for any type, so an album
        // section's `new` is kept too.
        category: validAnyCategory(section.category),
        pagingKey,
        nextCursor: (expansion && expansion.nextCursor) || section.nextCursor || null
      };
      const both = [...items, ...fetched];
      for (const type of new Set(both.map(i => i.type))) {
        if (pageable[type]) pageable[type].push(entry);
      }
      for (const [type, byCategory] of Object.entries(pageableByCategory)) {
        for (const category of new Set(both.filter(i => i.type === type).map(i => i.category))) {
          if (byCategory[category]) byCategory[category].push(entry);
        }
      }
    }
    byType.artist.push(...deriveArtistsFromSongs(untitledSongs));
    base.push({ id: provider.resolverId, byType });
    extra.push({ id: provider.resolverId, byType: extraByType });
  }

  if (shuffleupagus && Array.isArray(shuffleupagus.sections)) {
    addProvider(shuffleupagus.resolverId, shuffleupagus.resolverName);
    const byType = emptyByType();
    for (const section of shuffleupagus.sections) {
      // Its section is `personal`: its albums are Based on your listening.
      for (const raw of section.items || []) {
        const item = stamp(raw, section);
        if (byType[item.type]) byType[item.type].push(item);
      }
    }
    base.push({ id: shuffleupagus.resolverId, byType });
  }

  const page = [];
  for (const { type, title } of TYPE_SECTIONS) {
    let row = null;
    let rows = null;
    if (type === 'friend') {
      row = friendsRow(similarUsers, exclude);
    } else {
      // One dedupe across the first pages and the extra pages, so a paged
      // item a first page already showed stays where it is.
      const owned = mergeOwned([...base.map(p => p.byType[type]), ...extra.map(p => p.byType[type])]);
      const firstPages = new Set(owned.slice(0, base.length).flat());
      let items = [...interleave(owned.slice(0, base.length)), ...owned.slice(base.length).flat()];
      // Each album's place in the blend, before categoryRows splits it, so
      // Home's "Albums you might love" (app.js recommendationAlbums) can
      // put the rows back in blend order. Stamped on the single row too, so
      // the field means the same everywhere. These are mergeOwned's copies,
      // never a provider's cached objects.
      if (type === 'album') items.forEach((item, i) => { item.blendIndex = i; });
      if (type === 'playlist') {
        // Only the newest week of each weekly playlist (latest `date`, else
        // the provider's first, which is This Week): older weeks are history,
        // not a recommendation.
        const newest = new Map();
        for (const item of items) {
          if (!item.weekly) continue;
          const kept = newest.get(item.weekly.contextType);
          if (!kept || (item.weekly.date && kept.weekly.date && item.weekly.date > kept.weekly.date)) newest.set(item.weekly.contextType, item);
        }
        const keep = new Set(newest.values());
        items = items.filter(item => !item.weekly || keep.has(item));
        // Weekly playlists lead Playlists (recognized by the field their items
        // carry, not by provider), Exploration before Jams; the rest keep
        // their blended order.
        const rank = (item) => (item.weekly ? (WEEKLY_RANK[item.weekly.contextType] ?? 2) : 3);
        items = items.map((item, i) => ({ item, i }))
          .sort((a, b) => (rank(a.item) - rank(b.item)) || (a.i - b.i))
          .map(x => x.item);
        // History mixes go after the newest-week pick: dropping this week's
        // Jams first would let last week's take its place.
        if (excludePlaylistIds && excludePlaylistIds.size > 0) {
          items = items.filter(item => !excludePlaylistIds.has(item.id));
        }
      }
      if (CATEGORY_TABLES[type]) rows = categoryRows(type, items, firstPages, pageableByCategory[type], order, names);
      if (!rows && items.length) {
        const sources = sourcesFor(items, order, names);
        row = subsection({
          key: `type:${type}`, type, title, blended: sources.length > 1, sources, items
        });
        row.pageable = pageable[type];
        row.canLoadMore = row.pageable.length > 0;
      }
    }
    if (rows) page.push({ type, title, subsections: rows });
    else if (row) page.push({ type, title, subsections: [row] });
  }
  return page;
}

// Key prefix of a type's category rows.
const CATEGORY_ROW_PREFIX = { playlist: 'playlists', album: 'albums' };

// The Albums or Playlists section's category rows (`type` 'album' or
// 'playlist'), or null when the final list has fewer than two categories: the
// caller then builds today's single row (key type:<type>, category null).
// `items` is the merged list (for playlists, after the weekly and history-mix
// rules), so each row keeps its items' relative order and weekly playlists
// lead Made for you; in the artist row the artists take turns (byArtistTurns;
// `firstPages` is the Set of items that aren't from a loaded page).
// `pageableByCategory` is that type's { category: entries }.
function categoryRows(type, items, firstPages, pageableByCategory, order, names) {
  // A type with no table has no rows. Checked by key, not by negating a
  // `table` local: Tailwind scans this file, and a bang before that word
  // reads to it as the important variant of its `table` class.
  if (!Object.prototype.hasOwnProperty.call(CATEGORY_TABLES, type)) return null;
  const table = CATEGORY_TABLES[type];
  const rank = CATEGORY_RANK[type];
  const byCategory = new Map();
  for (const item of items) {
    const category = rank[item.category] != null ? item.category : 'other';
    if (!byCategory.has(category)) byCategory.set(category, []);
    byCategory.get(category).push(item);
  }
  if (byCategory.size < 2) return null;
  const rows = [];
  for (const { id, title } of table) {
    if (!byCategory.has(id)) continue;
    const rowItems = id === 'artist' ? byArtistTurns(byCategory.get(id), firstPages) : byCategory.get(id);
    const sources = sourcesFor(rowItems, order, names);
    const row = subsection({
      key: `${CATEGORY_ROW_PREFIX[type]}:${id}`,
      type,
      category: id,
      title: id === 'artist' ? artistRowTitle(rowItems.map(i => i.seedArtist)) : title,
      blended: sources.length > 1,
      sources,
      items: rowItems
    });
    row.pageable = (pageableByCategory && pageableByCategory[id]) || [];
    row.canLoadMore = row.pageable.length > 0;
    rows.push(row);
  }
  return rows;
}

// The page, plus the sections Home's weekly mirror reads (weeklyHomeEntries).
// The mirror is built before the history-mix exclusion: once a plugin
// returns Weekly Jams from getHistoryMixes too, the page leaves them out, but
// a restored playlist view of them and the queue drawer's "Go to source"
// still look them up in the mirror. Only the providers carry weekly
// playlists, so the second build skips Shuffleupagus and the Listeners row,
// and it runs only when something is excluded.
function buildRecommendationViews(args = {}) {
  const sections = buildRecommendationPage(args);
  const ids = args.excludePlaylistIds;
  const weeklySections = ids && ids.size > 0
    ? buildRecommendationPage({
      providers: args.providers,
      expandedSections: args.expandedSections,
      expandableResolverIds: args.expandableResolverIds
    })
    : sections;
  return { sections, weeklySections };
}

// Friends: one blended row, each service most similar first and the services
// alternating. Same name on two services stays
// two entries (not known to be the same person); followed, removed and self
// accounts are dropped by key.
// Only providers that are friend services make the row: a similar-users
// provider's id is the friend `service` it speaks for, and Follow looks the
// person up there (addFriendCore), so a provider whose plug-in has no
// `friends` capability would offer people nobody can follow. The app passes
// those ids as exclude.friendServices (the plug-ins with
// capabilities.friends, #1539 step 5); without it, nobody is offered.

function friendsRow(similarUsers, exclude) {
  const friendKeys = (exclude && exclude.friendKeys) || new Set();
  const selfKeys = (exclude && exclude.selfKeys) || new Set();
  const friendServices = (exclude && exclude.friendServices) || new Set();
  const lists = [];
  const order = [];
  const names = {};
  for (const provider of similarUsers || []) {
    if (!provider || !friendServices.has(provider.resolverId)) continue;
    const service = provider.resolverId;
    const seen = new Set();
    const list = [];
    for (const user of provider.users || []) {
      const username = user && typeof user.username === 'string' ? user.username.trim() : '';
      if (!username) continue;
      const key = `${service}:${username.toLowerCase()}`;
      if (seen.has(key) || friendKeys.has(key) || selfKeys.has(key)) continue;
      seen.add(key);
      list.push({
        type: 'friend',
        id: `similar:${service}:${username}`,
        name: username,
        service,
        similarity: user.similarity,
        avatarUrl: user.avatarUrl || null,
        // Their top few recent artists, for the card (strings only, at most 3).
        topArtists: Array.isArray(user.topArtists)
          ? user.topArtists.filter(n => typeof n === 'string' && n.trim()).slice(0, 3)
          : [],
        resolverId: service,
        sourceIds: [service]
      });
    }
    if (!list.length) continue;
    order.push(service);
    names[service] = provider.resolverName || service;
    lists.push(list);
  }
  // Each service's people most similar first, then the services alternate:
  // the two services score on different scales (ListenBrainz's own number vs
  // Parachord's shared-artist count for Last.fm), so one sort across both
  // would always put one service's people first. A tie keeps the service's
  // order, and no score sorts last.
  const score = (item) => (Number.isFinite(item.similarity) ? item.similarity : -Infinity);
  const bySimilarity = (list) => list
    .map((item, i) => ({ item, i }))
    .sort((a, b) => (score(b.item) - score(a.item)) || (a.i - b.i))
    .map(x => x.item);
  const items = interleave(lists.map(bySimilarity));
  if (!items.length) return null;
  const sources = sourcesFor(items, order, names);
  return subsection({
    key: 'friends:similar', type: 'friend', title: 'Listeners', blended: sources.length > 1, sources, items
  });
}

// The page's source filter (the filter bar under the hero, one pick for the
// whole page, like the other tabs' pills). `sourceId` null / 'all' keeps
// everything; otherwise a row keeps the items that source sent, so an artist
// Shuffleupagus and ListenBrainz both picked shows under either. Pure: never
// touches the row.
function filterRowBySource(sub, sourceId) {
  const items = (sub && sub.items) || [];
  if (!sourceId || sourceId === 'all') return items;
  return items.filter(item => (item.sourceIds || []).includes(sourceId));
}

// The filter bar's pills: every source on the page, in page order (a
// source's first appearance), with how many items it sent across the page.
function pageSources(sections) {
  const out = [];
  const byId = new Map();
  for (const section of sections || []) {
    for (const sub of section.subsections || []) {
      for (const src of sub.sources || []) {
        if (!byId.has(src.id)) { const entry = { id: src.id, name: src.name, count: 0 }; byId.set(src.id, entry); out.push(entry); }
      }
      for (const item of sub.items || []) {
        for (const id of item.sourceIds || []) if (byId.has(id)) byId.get(id).count++;
      }
    }
  }
  return out;
}

// Every subsection's items, in page order (what the resolution scheduler,
// MBID enrichment and the blocklist walk).
function flattenRecommendationItems(sections) {
  return (sections || []).flatMap(s => s.subsections.flatMap(sub => sub.items));
}

// Home's weekly playlist fields (homeData.weeklyJams / weeklyExploration),
// which the playlist view's pendingPlaylistLoad lookup and the weekly covers
// effect still read, built from the page's weekly rows: items carrying
// `weekly` (never recognized by provider). Home's old entry shape; `previous`
// is the current { weeklyJams, weeklyExploration }, and an entry whose week
// is unchanged is reused as is, so tracks a card already loaded survive a
// re-merge, and an unchanged list keeps its identity (the caller can then skip
// the state write). A list with no entries is null, as before it loaded.
const WEEKLY_FIELDS = { 'weekly-jam': 'weeklyJams', 'weekly-exploration': 'weeklyExploration' };
const WEEKLY_DESCRIPTIONS = {
  'weekly-jam': 'Your favorite tracks from the past week',
  'weekly-exploration': 'New discoveries based on your listening habits'
};
function weeklyHomeEntries(sections, previous) {
  const prev = previous || {};
  const prior = new Map();
  for (const field of Object.values(WEEKLY_FIELDS)) {
    for (const entry of prev[field] || []) if (entry && entry.id) prior.set(entry.id, entry);
  }
  const lists = { weeklyJams: [], weeklyExploration: [] };
  const seen = new Set();
  for (const section of sections || []) {
    for (const sub of section.subsections || []) {
      for (const item of sub.items || []) {
        const w = item.weekly;
        const field = w && WEEKLY_FIELDS[w.contextType];
        if (!field || seen.has(w.id)) continue;
        seen.add(w.id);
        // The row is blended: the curator is the item's own source.
        const source = (sub.sources || []).find(src => src.id === item.resolverId);
        const curator = (source && source.name) || item.resolverId || 'your service';
        const description = `${WEEKLY_DESCRIPTIONS[w.contextType]}, curated by ${curator}`;
        const old = prior.get(w.id);
        if (old && old.title === w.label && old.weekLabel === w.weekLabel
          && (old.date || null) === (w.date || null) && old.description === description) {
          lists[field].push(old);
          continue;
        }
        lists[field].push({
          id: w.id,
          title: w.label,
          weekLabel: w.weekLabel,
          description,
          date: w.date || null,
          tracks: (old && old.tracks) || [],
          tracksLoaded: !!(old && old.tracksLoaded)
        });
      }
    }
  }
  const out = {};
  for (const field of Object.values(WEEKLY_FIELDS)) {
    const next = lists[field];
    const before = prev[field];
    if (!next.length) out[field] = null;
    else if (Array.isArray(before) && before.length === next.length && before.every((e, i) => e === next[i])) out[field] = before;
    else out[field] = next;
  }
  return out;
}

// The Shuffleupagus (LLM) provider: its albums and artists (from
// loadAiRecommendations / the cache_ai_suggestions store key) become one
// titled section so the reasons and the AI identity stay visible. The section
// is `personal`, so its albums go to Based on your listening (artists have no
// category rows). `albums` is [{ title, artist, reason, art }], `artists`
// [{ name, reason, image }].
function shuffleupagusSection({ albums, artists } = {}) {
  const items = [];
  for (const album of albums || []) {
    if (!album || !album.title || !album.artist) continue;
    items.push({
      type: 'album',
      id: `shuffleupagus:album:${trackSlug(album.artist, album.title)}`,
      name: album.title,
      artist: album.artist,
      reason: album.reason || null,
      imageUrl: album.art || null,
      resolverId: 'shuffleupagus'
    });
  }
  for (const artist of artists || []) {
    if (!artist || !artist.name) continue;
    items.push({
      type: 'artist',
      id: `shuffleupagus:artist:${slug(artist.name)}`,
      name: artist.name,
      reason: artist.reason || null,
      imageUrl: artist.image || null,
      resolverId: 'shuffleupagus'
    });
  }
  if (!items.length) return null;
  return {
    resolverId: 'shuffleupagus',
    resolverName: 'Shuffleupagus',
    sections: [{
      title: 'Shuffleupagus',
      category: 'personal',
      items
    }]
  };
}


// Home's "Albums you might love": every album the Recommendations page shows
// (its `sections`, as buildRecommendationPage returns them) plus
// Shuffleupagus's own album picks (`aiAlbums`, homeData.aiRecommendations),
// once each. Provider albums keep the page's provider blend across its
// category rows (each item's `blendIndex`; an item cached before the field
// sorts by its position), so the leading row can't fill Home's row by itself.
// An album is dropped when its artist + title or its id was already kept: the
// card is keyed by id, and one id can arrive under two artist strings.
// `imageFor(item)` is the page's cover for an item. Pure; app.js memoizes it.
function homeRecommendationAlbums({ sections, aiAlbums, imageFor } = {}) {
  const out = [];
  const seen = new Set();
  const seenIds = new Set();
  const keyOf = (artist, title) => `${(artist || '').trim().toLowerCase()}|${(title || '').trim().toLowerCase()}`;
  const why = (label, reason) => (reason ? `${label} · ${reason}` : label);
  const keep = (key, id) => {
    if (seen.has(key) || (id && seenIds.has(id))) return false;
    seen.add(key);
    if (id) seenIds.add(id);
    return true;
  };
  // Collect first, then sort by blend position, then dedupe, so the earliest
  // copy in the blend wins.
  const picked = [];
  for (const section of sections || []) {
    for (const sub of (section && section.subsections) || []) {
      for (const item of (sub && sub.items) || []) {
        if (!item || item.type !== 'album' || !item.name) continue;
        const at = picked.length;
        picked.push({ item, sub, at, rank: Number.isFinite(item.blendIndex) ? item.blendIndex : at });
      }
    }
  }
  picked.sort((a, b) => (a.rank - b.rank) || (a.at - b.at));
  for (const { item, sub } of picked) {
    if (!keep(keyOf(item.artist, item.name), item.id)) continue;
    const source = (sub.sources || []).find(src => src.id === item.resolverId);
    const sourceLabel = item.resolverId === 'shuffleupagus'
      ? 'Shuffleupagus'
      : ((source && source.name) || item.resolverId || '');
    out.push({
      ...item,
      title: item.name,
      sourceLabel,
      imageUrl: imageFor ? imageFor(item) : (item.imageUrl || null),
      why: why(sourceLabel, item.reason)
    });
  }
  for (const album of aiAlbums || []) {
    if (!album || !album.title) continue;
    const id = `shuffleupagus:album:${trackSlug(album.artist || '', album.title)}`;
    if (!keep(keyOf(album.artist, album.title), id)) continue;
    out.push({
      ...album,
      id,
      resolverId: 'shuffleupagus',
      reason: album.reason || null,
      sourceLabel: 'Shuffleupagus',
      imageUrl: album.art || null,
      why: why('Shuffleupagus', album.reason)
    });
  }
  return out;
}

// A recommendations cache (or the history mixes' one) without one plug-in's
// entries (#1519): removing a plug-in forgets ITS cached answers, similar
// listeners and mixes, and keeps everyone else's. The same object when it had
// nothing cached; never mutated.
function cacheWithoutProvider(cache, resolverId) {
  if (!cache || !resolverId) return cache;
  const has = (map) => !!(map && Object.prototype.hasOwnProperty.call(map, resolverId));
  if (!has(cache.providers) && !has(cache.similarUsers)) return cache;
  const drop = (map) => {
    if (!has(map)) return map;
    const next = { ...map };
    delete next[resolverId];
    return next;
  };
  const out = { ...cache, providers: drop(cache.providers) };
  if (cache.similarUsers !== undefined) out.similarUsers = drop(cache.similarUsers);
  return out;
}

module.exports = {
  cacheWithoutProvider,
  PLAYLIST_CATEGORIES,
  ALBUM_CATEGORIES,
  CATEGORY_TABLES,
  categoryFor,
  playlistCategory,
  artistRowTitle,
  rowTitle,
  TYPE_SECTIONS,
  RECOMMENDATION_TYPES,
  blockedItemPick,
  normalizeRecommendationItem,
  normalizeRecommendationSections,
  deriveArtistsFromSongs,
  recommendationItemKey,
  dedupeItems,
  buildRecommendationPage,
  buildRecommendationViews,
  homeRecommendationAlbums,
  filterRowBySource,
  pageSources,
  flattenRecommendationItems,
  weeklyHomeEntries,
  shuffleupagusSection,
};
