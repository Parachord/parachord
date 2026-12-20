/**
 * Loading skeletons that must match the content they stand in for.
 *
 * - Recommendations → Artists (the default tab) rendered nothing while the
 *   recommendations were fetched: 86dd867 removed its skeleton as a "double
 *   skeleton", but the cards that shimmer their own images only exist once
 *   the fetch returns. The sectioned page (#1309) has its skeletons in
 *   src/renderer/components/recommendation-skeletons.js: cards, song rows,
 *   friends, a section (heading and row), the page, a provider still
 *   loading, a page still being fetched.
 * - Critical Darlings' skeleton was a different box from the album cards
 *   (112px cover vs 180px, 16px vs 12px padding, bordered white box vs the
 *   card background), so the list jumped when the picks arrived.
 *
 * The checks read the real cards' dimensions out of the source and require the
 * skeleton to use the same ones, so a restyle of either fails here.
 */

const fs = require('fs');
const path = require('path');

const app = require('../helpers/renderer-source').appWithPages(); // app.js and the pages moved out of it (#1451)

describe('Recommendations skeletons match the sectioned page', () => {
  const skel = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'components', 'recommendation-skeletons.js'), 'utf8');
  // The Recommendations page (components/recommendations-page.js, #1451).
  const view = app.slice(app.indexOf('const RecommendationsPage = React.memo('));
  const loading = view.slice(view.indexOf('recommendations.loading && allSections.length === 0 ?'), view.indexOf(": recommendations.error === 'not_configured' ?"));
  const renderSubsection = view.slice(view.indexOf('const renderSubsection = (sub, { cardRows = CARD_ROWS } = {}) => {'));
  const songRow = view.slice(view.indexOf('const songRow = (item, index, allSongs, section) => {'), view.indexOf('// ── Friends'));
  const friendCard = view.slice(view.indexOf('const friendCard = (item, index, row) => {'), view.indexOf("// ── One section's row"));
  const artistCard = view.slice(view.indexOf('const artistCard = (item, index) => {'), view.indexOf('const albumCard = (item, index) => {'));

  test('the empty page renders the page skeleton', () => {
    expect(loading).toMatch(/React\.createElement\(RecommendationsPageSkeleton, \{ cardCount: SECTION_PREVIEW \}\)/);
  });

  test('same grid as the section cards', () => {
    const grid = "gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))'";
    expect(renderSubsection).toContain(grid);
    expect(skel).toContain(grid);
  });

  test('same grid, card box and hexagon as the friend cards', () => {
    const grid = "gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))'";
    expect(renderSubsection).toContain(grid);
    expect(skel).toContain(grid);
    // The text block: name (20px after a 10px gap), source (16px), artists (two 16px lines).
    expect(friendCard).toContain("style: { marginTop: '2px', height: '16px', color: 'var(--text-secondary)' }");
    expect(friendCard).toContain("marginTop: '2px', height: '32px', lineHeight: '16px'");
    expect(skel).toContain("height: '32px'");
    // The card is components/listener-card.js's ListenerCard (Collection's
    // Friends tab uses it too).
    expect(friendCard).toContain('React.createElement(ListenerCard, {');
    const listener = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'components', 'listener-card.js'), 'utf8');
    for (const part of ["padding: '14px 12px'", "borderRadius: '10px'", "width: '100px', height: '100px'", "marginTop: '10px', height: '20px'"]) {
      expect(listener).toContain(part);
      expect(skel).toContain(part);
    }
    const hex = listener.match(/const HEXAGON = '(polygon\([^']+\))'/)[1];
    expect(skel).toContain(hex);
  });

  test('same card box', () => {
    // The artist card is components/artist-card.js's ArtistCard.
    expect(artistCard).toContain('React.createElement(ArtistCard, {');
    const shared = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'components', 'artist-card.js'), 'utf8');
    expect(shared).toMatch(/backgroundColor: 'var\(--card-bg\)', boxShadow: 'var\(--card-shadow\)'/);
    expect(skel).toMatch(/backgroundColor: 'var\(--card-bg\)', boxShadow: 'var\(--card-shadow\)'/);
    expect(shared).toMatch(/className: 'aspect-square relative overflow-hidden'/);
    expect(skel).toMatch(/className: 'aspect-square shimmer-strong animate-shimmer'/);
    expect(shared).toMatch(/e\('div', \{ className: 'p-3' \}/);
    expect(skel).toMatch(/React\.createElement\('div', \{ className: 'p-3' \}/);
  });

  test('same song row padding and columns', () => {
    // The song rows are the shared TrackRow (with a duration column), and
    // their placeholder is its own TrackRowSkeleton: render both and compare.
    expect(songRow).toMatch(/React\.createElement\(TrackRow,[\s\S]*duration: true/);
    expect(skel).toContain('return React.createElement(TrackRowSkeleton, { index, duration: true });');
    global.React = require('react');
    const { renderToStaticMarkup } = require('react-dom/server');
    const { TrackRow, TrackRowSkeleton } = require('../../src/renderer/components/track-lists');
    const row = renderToStaticMarkup(React.createElement(TrackRow, {
      track: { id: 'a', title: 'T', artist: 'A', duration: 200 }, number: '01', duration: true,
      sources: { trackSources: {}, playbackResolvers: [], resolverOrder: [] }, allResolvers: [], onPlay() {}, onOpenArtist() {},
    }));
    const ph = renderToStaticMarkup(React.createElement(TrackRowSkeleton, { duration: true }));
    expect(row).toMatch(/class="card-button flex items-center gap-4 py-3 px-4 /);
    expect(ph).toMatch(/class="flex items-center gap-4 py-3 px-4"/);
    for (const css of ['border-radius:8px;margin-bottom:2px', 'width:32px', 'flex:1 1 0;min-width:0', 'flex:0.7 1 0;min-width:0', 'width:50px', 'width:var(--source-col, 140px);flex-shrink:0;min-height:24px']) {
      expect([css, row.includes(css)]).toEqual([css, true]);
      expect([css, ph.includes(css)]).toEqual([css, true]);
    }
  });

  test('a collapsed section shows two full rows of cards (one of people), measured, and a skeleton section the same', () => {
    // The page measures how many cards fit across (the grids' minimums and
    // 16px gap inside the p-6 box); a collapsed card section shows two full
    // rows and Listeners one, so See all only adds rows.
    const effect = app.slice(app.indexOf('// Measure the Recommendations grids\' column count'), app.indexOf('}, [activeView, recommendationsScrollContainerReady]);'));
    expect(effect).toContain('const width = Math.max(0, el.clientWidth - 48);');
    expect(effect).toContain('const fit = (min) => Math.max(1, Math.floor((width + 16) / (min + 16)));');
    expect(effect).toContain('const next = { cards: fit(160), friends: fit(150) };');
    // Only a changed count is a state write (every setState is a full-app render).
    expect(effect).toContain('prev.cards === next.cards && prev.friends === next.friends ? prev : next');
    expect(effect).toContain('observer.disconnect()');
    expect(view).toContain('const CARD_ROWS = 2;');
    expect(view).toContain('const SECTION_PREVIEW = (recommendationsGridColumns.cards || 6) * CARD_ROWS;');
    expect(view).toContain('const FRIEND_PREVIEW = recommendationsGridColumns.friends || 6;');
    expect(renderSubsection).toContain("const preview = isSongs ? SONG_PREVIEW : sub.type === 'friend' ? FRIEND_PREVIEW : (recommendationsGridColumns.cards || 6) * cardRows;");
    expect(skel).toContain('const CARD_PREVIEW = 6;');
    const songs = view.match(/const SONG_PREVIEW = (\d+);/)[1];
    expect(skel).toContain(`const SONG_PREVIEW = ${songs};`);
  });

  test('providers still loading get one unlabeled skeleton after the content sections, before Friends', () => {
    // One unlabeled skeleton: a provider can answer "not ready" (Amazon Music
    // active without a subscription), so naming one promised sections that
    // never came (#1328 review). Only on All: a source pick shows what that
    // source sent.
    expect(view).toMatch(/!filteringOne && recommendationsPending\.some\(p => !p\.friends\) && React\.createElement\(RecommendationSectionSkeleton, \{\s*key: 'rec-pending', count: SECTION_PREVIEW\s*\}/);
    expect(view).not.toMatch(/badge: p\.name/);
    // Friends is last, so a pending provider never pushes content down from above.
    const list = view.slice(view.indexOf('...contentBlocks,'));
    const pending = list.indexOf("key: 'rec-pending'");
    expect(pending).toBeGreaterThan(0);
    expect(list.indexOf('friendsSection && renderTypeSection(friendsSection)')).toBeGreaterThan(pending);
    expect(view).not.toContain("title: 'Shuffleupagus'");
  });

  test('Shuffleupagus thinking: a card tail on the Albums and Artists rows, or one Albums section skeleton when neither exists', () => {
    // Only while there are no picks to show (a refresh keeps the cached batch as real cards).
    expect(view).toMatch(/const llmHasPicks = !!\(ai && \(\(ai\.albums \|\| \[\]\)\.length > 0 \|\| \(ai\.artists \|\| \[\]\)\.length > 0\)\);/);
    expect(view).toMatch(/const llmLoading = !!ai\?\.loading && !llmHasPicks;/);
    // Albums split into category rows (#1377): Shuffleupagus's albums are
    // Based on your listening, so its tail goes on that row.
    expect(view).toMatch(/const LLM_TAIL_ROWS = new Set\(\['type:album', 'type:artist', 'albums:personal'\]\);/);
    expect(renderSubsection).toMatch(/const llmTail = llmLoading && LLM_TAIL_ROWS\.has\(sub\.key\) && \(!filteringOne \|\| activeSourceFilter === 'shuffleupagus'\) \? LLM_TAIL : 0;/);
    expect(renderSubsection).toMatch(/Array\.from\(\{ length: llmTail \}[\s\S]{0,160}RecommendationCardSkeleton/);
    // The tail trails the row's real preview, never replaces it.
    expect(renderSubsection).toMatch(/const visible = expanded \? items : items\.slice\(0, preview\);/);
    expect(renderSubsection).toMatch(/const canExpand = items\.length > preview;/);
    expect(renderSubsection).not.toMatch(/preview - llmTail/);
    const grid = renderSubsection.slice(renderSubsection.indexOf('...visible.map((item, index) => cardFor(item, index, sub))'));
    expect(grid.indexOf('...visible.map((item, index) => cardFor(item, index, sub))')).toBe(0);
    expect(grid.indexOf('Array.from({ length: llmTail }')).toBeGreaterThan(0);
    // The Albums slot only when there is no album section at all: with one,
    // the tail or the Based on your listening placeholder covers it.
    expect(view).toMatch(/const llmPlaceholder = llmLoading && !filteringOne && !allSections\.some\(s => s\.type === 'album'\) && !allSubsections\.some\(s => LLM_TAIL_ROWS\.has\(s\.key\)\);/);
    // The slot is a whole section under the Albums heading its picks will
    // bring, placed after Songs.
    expect(view).toMatch(/llmPlaceholder && React\.createElement\(RecommendationSectionSkeleton, \{ key: 'type:album-pending', kind: 'cards', lines: 3, title: 'Albums', count: SECTION_PREVIEW \}\)/);
    expect(view.match(/contentBlocks\.push\(llmSlot\)/g) || []).toHaveLength(2);
  });

  test('Shuffleupagus thinking with Albums in category rows and no Based on your listening row: one row of album card skeletons under that subsection title', () => {
    const typeSection = view.slice(view.indexOf('const renderTypeSection = (section) => {'), view.indexOf('// ── The page'));
    const pending = view.slice(view.indexOf('const llmPersonalPendingRow = '), view.indexOf('const renderTypeSection = (section) => {'));
    expect(pending).toMatch(/^const llmPersonalPendingRow = llmLoading && React\.createElement\('div', \{ key: 'albums:personal-pending' \}/);
    expect(pending).toMatch(/React\.createElement\(SectionHeader, \{ title: 'Based on your listening', size: 'sub', style: SECTION_HEADER_GAP \}\)/);
    // The real cards' grid, one row of cards (what each category row shows
    // when Albums has several), album cards' two text lines.
    expect(pending).toContain("gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))'");
    expect(pending).toMatch(/Array\.from\(\{ length: \(recommendationsGridColumns\.cards \|\| 6\) \* 1 \}, \(_, i\) => React\.createElement\(RecommendationCardSkeleton, \{ key: `rec-llm-\$\{i\}`, index: i, lines: 3 \}\)\)/);
    // It counts as a row: the section's rows show one row of cards each.
    expect(typeSection).toContain('const rowCount = visibleRows.length + (llmPersonalPending ? 1 : 0);');
    expect(typeSection).toContain('if (llmPersonalPending) rows.splice(newAt + 1, 0, llmPersonalPendingRow);');
  });

  test('Friends shows hexagon skeletons while its answer is pending and nothing is cached', () => {
    expect(view).toMatch(/const friendsPending = !filteringOne && recommendationsPending\.some\(p => p\.friends\);/);
    // Under the Friends heading the real section brings, so the page does
    // not reflow a heading in when the answer lands.
    expect(view).toMatch(/!friendsSection && friendsPending && React\.createElement\(RecommendationSectionSkeleton, \{ key: 'type:friend-pending', kind: 'friends', title: 'Listeners', count: FRIEND_PREVIEW \}\)/);
    // The pending entry is added only for a lookup with nothing cached to
    // show (and not for a provider whose last answer was empty: quiet), and
    // leaves the list when that lookup settles.
    const load = app.slice(app.indexOf('const providers = metaOnly'), app.indexOf('// "Load more" for a titled section'));
    expect(load).toMatch(/\.concat\(similarToFetch\s*\.filter\(p => !similarStale\[p\.id\] && !recommendationsQuietRef\.current\.has\(`friends:\$\{p\.id\}`\)\)\s*\.map\(p => \(\{ id: `friends:\$\{p\.id\}`, name: p\.name \|\| p\.id, friends: true \}\)\)\)/);
    const fetchBlock = load.slice(load.indexOf('const fetchSimilarUsers = async (provider) => {'), load.indexOf('await Promise.all(['));
    expect(fetchBlock).toMatch(/applyFresh\(\);\s*if \(isLatest\(\)\) setRecommendationsPending\(prev => prev\.filter\(p => p\.id !== `friends:\$\{provider\.id\}`\)\);/);
  });

  test('an open section loading its next page shows placeholders only while its pages bring it items', () => {
    // In flight per provider section (two types' rows can share one), shown
    // per row: a page that brought this row nothing of its type ends its tail.
    expect(renderSubsection).toMatch(/const showLoadingTail = expanded && \(sub\.pageable \|\| \[\]\)\.some\(p => \{/);
    expect(renderSubsection).toMatch(/if \(!recommendationsLoadingMore\[p\.pagingKey\]\) return false;/);
    expect(renderSubsection).toMatch(/return !expansion \|\| !Array\.isArray\(expansion\.lastPageTypes\) \|\| expansion\.lastPageTypes\.includes\(sub\.type\);/);
    expect(renderSubsection).toMatch(/showLoadingTail[\s\S]{0,200}RecommendationCardSkeleton/);
    expect(renderSubsection).toMatch(/showLoadingTail[\s\S]{0,200}RecommendationSongRowSkeleton/);
    // The page fetch records which types it brought.
    const more = app.slice(app.indexOf('const loadMoreRecommendationSection = async'), app.indexOf('// Re-merge when a "load more" answered'));
    expect(more).toMatch(/lastPageTypes: \[\.\.\.new Set\(result\.items\.map\(i => i && i\.type\)\.filter\(Boolean\)\)\]/);
    expect(more).toMatch(/exhausted: true, lastPageTypes: \[\]/);
    // The loading tail's cards use the row's own preview, not the whole-page
    // SECTION_PREVIEW, so a one-row category row shows one row of placeholders.
    expect(renderSubsection).toMatch(/showLoadingTail[\s\S]{0,200}Array\.from\(\{ length: preview \}[\s\S]{0,120}RecommendationCardSkeleton/);
  });

  test('the real section header and the skeleton header share the heading line', () => {
    const header = view.slice(view.indexOf('const subsectionHeader = (sub, items, { expanded, showToggle }) =>'), view.indexOf('const renderSubsection = (sub, { cardRows = CARD_ROWS } = {}) => {'));
    // Both draw the app's SectionHeader with the shared gap below it.
    expect(header).toMatch(/React\.createElement\(SectionHeader, \{/);
    expect(header).toContain('style: SECTION_HEADER_GAP');
    expect(skel).toMatch(/React\.createElement\(SectionHeader, \{/);
    expect(skel).toContain('style: SECTION_HEADER_GAP');
    // The unnamed heading's bar is inline in the title's line, so it keeps
    // the title's 30px line height.
    expect(skel).toMatch(/display: 'inline-block', verticalAlign: 'middle'/);
    // (2500: the window grew with Shuffleupagus's Albums placeholder, #1377.)
    expect(view).toMatch(/const renderTypeSection = \(section\) => \{[\s\S]{0,2500}React\.createElement\('div', \{ key: `type:\$\{section\.type\}`, className: 'mb-10', style: \{ display: 'flex', flexDirection: 'column', gap: '32px' \} \}/);
    expect(skel).toContain("React.createElement('div', { className: 'mb-10', 'aria-hidden': 'true' }");
  });

  test('the pending list is set before the provider fetch and cleared once results apply', () => {
    const load = app.slice(app.indexOf('const providers = metaOnly'), app.indexOf('// "Load more" for a titled section'));
    const set = load.indexOf('setRecommendationsPending(toFetch');
    const fetch = load.indexOf('...toFetch.map(async (provider) => {');
    expect(set).toBeGreaterThan(-1);
    expect(set).toBeLessThan(fetch);
    // Each provider leaves the list as its answer lands; the round's end clears it.
    expect(load).toMatch(/applyFresh\(\);\s*if \(isLatest\(\)\) setRecommendationsPending\(prev => prev\.filter\(p => p\.id !== provider\.id\)\);/);
    expect(load.slice(load.indexOf('saveRecommendationsCache();'))).toMatch(/if \(!isLatest\(\)\) return;\s*setRecommendationsPending\(\[\]\);/);
    // Only providers with nothing on screen get one (a refresh updates in place).
    expect(load).toMatch(/\.filter\(p => !\(\(providerSectionsRef\.current\[p\.id\] \|\| \{\}\)\.sections \|\| \[\]\)\.length\)/);
    // ...and not a provider whose last answer had nothing (empty or not ready).
    expect(load).toMatch(/\.filter\(p => !recommendationsQuietRef\.current\.has\(p\.id\)\)/);
  });

  test('a provider is marked quiet by an empty or not-ready answer, and cleared by one with sections', () => {
    const load = app.slice(app.indexOf('const providers = metaOnly'), app.indexOf('// "Load more" for a titled section'));
    expect(load).toMatch(/if \(fresh\[provider\.id\]\.sections\.length > 0\) recommendationsQuietRef\.current\.delete\(provider\.id\);\s*else recommendationsQuietRef\.current\.add\(provider\.id\);/);
    expect(load).toMatch(/if \(error\?\.notReady\) \{[\s\S]{0,400}?recommendationsQuietRef\.current\.add\(provider\.id\);/);
  });
});

describe('Recommendations skeleton components render', () => {
  global.React = global.React || require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const skeletons = require('../../src/renderer/components/recommendation-skeletons');
  const {
    RecommendationsPageSkeleton,
    RecommendationSectionSkeleton,
    RecommendationFriendSkeleton
  } = skeletons;
  const count = (html, needle) => html.split(needle).length - 1;
  const render = (C, props) => renderToStaticMarkup(React.createElement(C, props));

  test('the page skeleton is a Songs section then an Albums section, each with a heading', () => {
    const html = render(RecommendationsPageSkeleton);
    // Albums: one collapsed card row; Songs: one collapsed song list.
    expect(count(html, 'aspect-square')).toBe(6);
    expect(count(html, 'flex items-center gap-4 py-3 px-4')).toBe(5);
    expect(count(html, 'data-skeleton="section-heading"')).toBe(2);
    expect(count(html, 'data-skeleton="tag"')).toBe(0);
    // The page passes its measured cards-per-row.
    expect(count(render(RecommendationsPageSkeleton, { cardCount: 4 }), 'aspect-square')).toBe(4);
    // Songs first, as on the page.
    expect(html.indexOf('flex items-center gap-4 py-3 px-4')).toBeLessThan(html.indexOf('aspect-square'));
  });

  test('a section skeleton draws its heading (a bar, or the known title) and the row its kind shows', () => {
    const songs = render(RecommendationSectionSkeleton, { kind: 'songs' });
    expect(count(songs, 'flex items-center gap-4 py-3 px-4')).toBe(5);
    expect(songs).not.toContain('<h2');
    // The bar sits in the section title's style, so it is the title's height.
    expect(songs).toContain('font-size:20px;font-weight:700');
    const cards = render(RecommendationSectionSkeleton, { kind: 'cards', lines: 2, title: 'Albums' });
    expect(count(cards, 'aspect-square')).toBe(6);
    expect(cards).toMatch(/<h2[^>]*>Albums<\/h2>/);
    const friends = render(RecommendationSectionSkeleton, { kind: 'friends', title: 'Listeners' });
    expect(count(friends, 'data-skeleton="friend"')).toBe(6);
  });

  test('a friend skeleton is a hexagon placeholder', () => {
    const html = render(RecommendationFriendSkeleton, { index: 2 });
    expect(html).toContain('data-skeleton="friend"');
    expect(html).toContain('clip-path:polygon(50% 0%, 93.3% 25%, 93.3% 75%, 50% 100%, 6.7% 75%, 6.7% 25%)');
  });

  test('every skeleton export renders aria-hidden', () => {
    for (const [name, C] of Object.entries(skeletons)) {
      expect([name, render(C)]).toEqual([name, expect.stringMatching(/^<div[^>]*aria-hidden="true"/)]);
    }
  });

  test('the subsection skeleton is gone (each section is one row)', () => {
    expect(skeletons.RecommendationSubsectionSkeleton).toBeUndefined();
  });
});

describe('Critical Darlings skeleton matches the album cards', () => {
  const view = app.slice(app.indexOf("activeView === 'critics-picks' && React.createElement"));
  const skeleton = view.slice(view.indexOf('// Skeleton loading state'), view.indexOf('// Albums grid with filter/sort'));
  const cards = view.slice(view.indexOf('// Albums grid with filter/sort'));

  const cardStyle = cards.slice(cards.indexOf("className: 'group flex gap-4 cursor-grab"), cards.indexOf('draggable: true'));
  const coverStyle = cards.slice(cards.indexOf('album-art-container'), cards.indexOf('background: album.albumArt === null'));

  test('same list spacing and card gap', () => {
    expect(cards).toMatch(/return React\.createElement\('div', \{(\s*role: 'list',)?\s*className: 'space-y-3 pb-6'/);
    expect(skeleton).toMatch(/className: 'space-y-3 pb-6'/);
    expect(cardStyle).toMatch(/flex gap-4/);
    expect(skeleton).toMatch(/className: 'flex gap-4',/);
  });

  test('same card padding, radius, background and shadow', () => {
    for (const [prop, value] of [['padding', "'12px'"], ['borderRadius', "'10px'"], ['backgroundColor', "'var(--card-bg)'"], ['boxShadow', "'var(--card-shadow)'"]]) {
      expect(cardStyle).toContain(`${prop}: ${value}`);
      expect(skeleton).toContain(`${prop}: ${value}`);
    }
  });

  test('same cover size and radius', () => {
    expect(coverStyle).toMatch(/width: '180px',\s*height: '180px',/);
    expect(coverStyle).toMatch(/borderRadius: '8px'/);
    expect(skeleton).toMatch(/width: '180px', height: '180px', flexShrink: 0, borderRadius: '8px'/);
  });

  test('the old 112px box is gone', () => {
    expect(skeleton).not.toMatch(/w-28 h-28|bg-white rounded-xl border/);
  });
});

describe('Home skeletons match the Home rows', () => {
  const dir = path.join(__dirname, '..', '..', 'src', 'renderer', 'components');
  const sections = fs.readFileSync(path.join(dir, 'home-sections.js'), 'utf8');
  const skeletons = fs.readFileSync(path.join(dir, 'home-skeletons.js'), 'utf8');
  const sk = require('../../src/renderer/components/home-skeletons');

  test('the row sizes are the spec values', () => {
    expect(sk.HOME_TILE_HEIGHT).toBe(72);
    expect(sk.HOME_ROW_CARDS).toBe(6);
    expect(sk.HOME_HALF_ROW_CARDS).toBe(3);
    expect(sk.HOME_CONCERT_CARDS).toBe(4);
  });

  test('Home\'s album and playlist cards are the app\'s card, and so are their skeletons', () => {
    const app = require('../helpers/renderer-source').appWithPages(); // app.js and the pages moved out of it (#1451)
    // The Playlists page's grid is the shared PlaylistCard too.
    expect(app).toMatch(/React\.createElement\(PlaylistCard, Object\.assign\(\{\s*role: 'listitem',\s*key: playlist\.id,/);
    expect(app).toContain("className: 'card-grid gap-x-4 gap-y-5'");
    expect(sk.HOME_CARD_BOX).toEqual({ padding: '10px', borderRadius: '10px', backgroundColor: 'var(--card-bg)', boxShadow: 'var(--card-shadow)' });
    expect(sk.HOME_CARD_ART_RADIUS).toBe(8);
    // Both cards and the skeleton card use the box; the cards get the hover lift.
    // The shared playlist and album cards use the box.
    for (const f of ['album-card.js', 'playlist-card.js']) {
      expect(fs.readFileSync(path.join(dir, f), 'utf8')).toMatch(/style: Object\.assign\(\{\}, HOME_CARD_BOX/);
    }
    expect(skeletons).toContain('style: Object.assign({}, HOME_CARD_BOX');
    expect(skeletons).toContain('borderRadius: `${HOME_CARD_ART_RADIUS}px`');
  });

  test('album card skeletons have two subtitle lines (the artist and the year); playlist card skeletons one ("Refreshed …")', () => {
    const React = require('react');
    const { renderToStaticMarkup } = require('react-dom/server');
    const bars = (props) => (renderToStaticMarkup(React.createElement(sk.CardRowSkeleton, Object.assign({ count: 1 }, props))).match(/h-3[ "]/g) || []).length;
    expect(bars({})).toBe(2);
    expect(bars({ lines: 1 })).toBe(1);
    const page = fs.readFileSync(path.join(dir, 'home-page.js'), 'utf8');
    expect(page).toContain("skeletonSection('albums', 'Albums you might love', React.createElement(CardRowSkeleton, { count: rowCards, lines: 2 }))");
    expect(page).toContain("skeletonSection('playlists', 'Your playlists, freshest first', React.createElement(CardRowSkeleton, { count: rowCards, lines: 1 }))");
  });

  test('card rows and their skeletons share one gap', () => {
    expect(sk.HOME_ROW_GAP).toBe(16);
    expect(sk.HOME_CARD_TEXT_GAP).toBe(10);
    expect(sections).toContain('${HOME_ROW_GAP}px');
    expect(skeletons).toContain('${HOME_ROW_GAP}px');
    for (const f of ['album-card.js', 'playlist-card.js']) {
      expect(fs.readFileSync(path.join(dir, f), 'utf8')).toContain('${HOME_CARD_TEXT_GAP}px');
    }
    expect(skeletons).toContain('${HOME_CARD_TEXT_GAP}px');
    expect(sections).not.toMatch(/minmax\(0, 1fr\)\)`, '16px'\)/);
  });

  test('both files use the same HOME_* constants', () => {
    for (const name of ['HOME_TILE_HEIGHT', 'HOME_ROW_CARDS', 'HOME_HALF_ROW_CARDS', 'HOME_CONCERT_CARDS']) {
      expect(sections).toContain(name);
      expect(skeletons).toContain(name);
    }
  });

  test('both files use the same grid strings', () => {
    const grids = (src) => new Set(src.match(/repeat\([^)]*, minmax\(0, 1fr\)\)/g));
    const inSections = grids(sections);
    expect(inSections.size).toBeGreaterThan(0);
    // Card counts fit the content width (#1389): the rows and the concerts
    // take theirs from the page (rowCards / concertCards), which hands the
    // same count to the skeletons, so both build the same string.
    expect(inSections.has('repeat(${cards}, minmax(0, 1fr))')).toBe(true);
    expect(grids(skeletons).has('repeat(${count}, minmax(0, 1fr))')).toBe(true);
    const page = fs.readFileSync(path.join(dir, 'home-page.js'), 'utf8');
    expect(page).toContain('cards: concertCards })');
    expect(page).toContain('React.createElement(ConcertRowSkeleton, { count: concertCards })');
    // Jump back in: one shared grid string (four across, two by two when
    // narrow) and gap, used by the row and its skeleton.
    expect(sections).toContain('gridTemplateColumns: HOME_JUMP_GRID, gap: `${HOME_JUMP_GAP}px`');
    expect(skeletons).toContain('gridTemplateColumns: HOME_JUMP_GRID, gap: `${HOME_JUMP_GAP}px`');
    expect(sections).not.toContain("'repeat(4, minmax(0, 1fr))'");
    expect(sections).toContain('repeat(${cards}, minmax(0, 1fr))');
    expect(sections).toContain('repeat(${HOME_HALF_ROW_CARDS}, minmax(0, 1fr))');
    expect(skeletons).toContain('repeat(${cols}, minmax(0, 1fr))');
  });

  test('the jump tile skeleton uses the real tile\'s background token', () => {
    expect(sections).toMatch(/reveal\.shown \? 'var\(--accent-surface\)' : 'var\(--bg-secondary\)'/);
    const jump = skeletons.slice(skeletons.indexOf('function JumpBackInSkeleton'), skeletons.indexOf('function CardRowSkeleton'));
    expect(jump).toContain("backgroundColor: 'var(--bg-secondary)'");
    expect(jump).not.toContain('--card-bg');
  });

  test('Fresh Drops and Critical Darlings halves share one fixed basis, loading or loaded', () => {
    expect(sk.HOME_HALF_FLEX).toBe(`0 0 calc(50% - ${sk.HOME_HALF_GAP / 2}px)`);
    expect(sections).toContain("flex: stacked ? '0 0 auto' : HOME_HALF_FLEX");
    // The loading half renders CardRowSkeleton inside the same section box.
    expect(sections).toContain('e(CardRowSkeleton, { count: HOME_HALF_ROW_CARDS, lines: 1 })');
  });

  test('the tile and card box match the real ones', () => {
    expect(sections).toContain('height: `${HOME_TILE_HEIGHT}px`');
    expect(skeletons).toContain('height: `${HOME_TILE_HEIGHT}px`');
    expect(fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'components', 'card-art.js'), 'utf8')).toMatch(/aspectRatio: '1'/);
    expect(skeletons).toContain('aspect-square');
  });

  test('skeletons render', () => {
    global.React = global.React || require('react');
    const { renderToStaticMarkup } = require('react-dom/server');
    expect(renderToStaticMarkup(React.createElement(sk.JumpBackInSkeleton))).toContain('shimmer');
    expect((renderToStaticMarkup(React.createElement(sk.CardRowSkeleton, { count: 6 })).match(/aspect-square/g) || []).length).toBe(6);
    expect((renderToStaticMarkup(React.createElement(sk.CardRowSkeleton, { count: 3, columns: 3 })).match(/aspect-square/g) || []).length).toBe(3);
    expect(renderToStaticMarkup(React.createElement(sk.ConcertRowSkeleton))).toContain('shimmer');
    // The card's 72px photo box, padding 10 (home-sections.js ConcertCard).
    expect(renderToStaticMarkup(React.createElement(sk.ConcertRowSkeleton))).toContain('flex:0 0 72px;height:72px');
  });
});

describe('Recommendations card skeletons match the shared cards', () => {
  global.React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { RecommendationCardSkeleton } = require('../../src/renderer/components/recommendation-skeletons');
  const sk = require('../../src/renderer/components/home-skeletons');

  test('an album or playlist row (lines 2) gets the inset card: the card box and rounded art', () => {
    const html = renderToStaticMarkup(React.createElement(RecommendationCardSkeleton, { lines: 2 }));
    expect(html).toContain(`padding:${sk.HOME_CARD_BOX.padding};border-radius:${sk.HOME_CARD_BOX.borderRadius}`);
    expect(html).toContain(`gap:${sk.HOME_CARD_TEXT_GAP}px`);
    expect(html).toContain(`border-radius:${sk.HOME_CARD_ART_RADIUS}px`);
  });

  test('an artist row (lines 1) keeps the full-bleed card', () => {
    const html = renderToStaticMarkup(React.createElement(RecommendationCardSkeleton, { lines: 1 }));
    expect(html).toContain('class="rounded-lg overflow-hidden"');
    expect(html).toContain('class="p-3"');
  });
});

describe('Recommendations album cards show the release year', () => {
  test('the year is the third line, always reserved, and the album skeleton has it', () => {
    const app = require('../helpers/renderer-source').appWithPages(); // app.js and the pages moved out of it (#1451)
    const card = app.slice(app.indexOf('const albumCard = (item, index) => {'), app.indexOf('const playlistCard = (item, index, section) => {'));
    expect(card).toContain("const year = entry && entry.date ? String(entry.date).slice(0, 4) : '';");
    expect(card).toContain("subtitle: year || '\\u00a0',");
    global.React = require('react');
    const { renderToStaticMarkup } = require('react-dom/server');
    const { RecommendationCardSkeleton } = require('../../src/renderer/components/recommendation-skeletons');
    const bars = (lines) => (renderToStaticMarkup(React.createElement(RecommendationCardSkeleton, { lines })).match(/shimmer-light/g) || []).length;
    expect(bars(3)).toBe(bars(2) + 1);
  });
});

describe('Pop of the Tops', () => {
  const app = require('../helpers/renderer-source').appWithPages(); // app.js and the pages moved out of it (#1451)
  test('album cards show the release year, from Apple\'s date text', () => {
    expect(app).toContain("subtitle: chartAlbumYear(item) || '\\u00a0',");
    // The plug-ins' chart items keep the date as the source sent it (lib/charts.js).
    expect(require('fs').readFileSync(require('path').join(__dirname, '../../src/renderer/lib/charts.js'), 'utf8')).toContain('releaseDate: item.releaseDate || null,');
    expect(app).toMatch(/if \(item\.releaseDate\) return String\(item\.releaseDate\)\.slice\(0, 4\);/);
    expect(app).toMatch(/d\.getUTCFullYear\(\)/);
  });
  test('its placeholders are the shared ones, in the real layout', () => {
    expect(app).toContain("React.createElement(CardSkeleton, { key: `skeleton-${i}`, index: i, lines: 2 })");
    expect(app).toMatch(/React\.createElement\(TrackRowSkeleton, \{\s*key: `skeleton-row-\$\{i\}`, index: i, duration: true,/);
    // The rows and their placeholder share the play-count column, always there
    // whatever the source, so the rows line up with it.
    expect(app).toContain("cells: [{ key: 'listeners', width: '90px', align: 'right' }]");
    expect(app).toContain("cells: [{ key: 'listeners', content: playCount(track), width: '90px', align: 'right' }]");
  });
});

describe('TrackRowSkeleton has TrackRow\'s columns', () => {
  global.React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { TrackRow, TrackRowSkeleton } = require('../../src/renderer/components/track-lists');
  test('number, title, artist, a cell, duration and the icon column match', () => {
    const cells = [{ key: 'x', width: '90px', align: 'right', content: 'x' }];
    const row = renderToStaticMarkup(React.createElement(TrackRow, { track: { id: 'a', title: 'T', artist: 'A' }, number: '01', duration: true, cells, sources: {}, allResolvers: [] }));
    const skel = renderToStaticMarkup(React.createElement(TrackRowSkeleton, { duration: true, cells }));
    for (const css of ['width:32px', 'flex:1 1 0;min-width:0', 'flex:0.7 1 0;min-width:0', 'width:90px', 'width:50px', 'width:var(--source-col, 140px);flex-shrink:0;min-height:24px']) {
      expect([css, row.includes(css)]).toEqual([css, true]);
      expect([css, skel.includes(css)]).toEqual([css, true]);
    }
  });
});

describe('Critical Darlings and Concerts', () => {
  const app = require('../helpers/renderer-source').appWithPages(); // app.js and the pages moved out of it (#1451)
  test('a Critical Darlings card shows the album\'s release date, from MusicBrainz, its line always kept', () => {
    expect(app).toMatch(/if \(activeView !== 'critics-picks'\) return;\s*queueReleaseDateLookups\(criticsPicks\.map\(album => \(\{ artist: album\.artist, title: album\.title \}\)\)\);/);
    expect(app).toContain("return (known && known.date && formatCalendarDate(known.date, 'long')) || '\\u00a0';");
  });
  test('a concert row has no reason column; the reason is its tooltip', () => {
    expect(app).not.toMatch(/\/\/ Reason column/);
    expect(app).toContain("'data-tooltip': reasonText || undefined,");
  });
});

describe('a track row\'s duration sits against its source icons', () => {
  global.React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { TrackRow, TrackRowSkeleton } = require('../../src/renderer/components/track-lists');
  test('the icons sit right-aligned against the duration, which is the last column', () => {
    const row = renderToStaticMarkup(React.createElement(TrackRow, {
      track: { id: 'a', title: 'T', artist: 'A', duration: 200, sources: { spotify: { confidence: 1 } } }, number: '01', duration: true,
      sources: { trackSources: {}, playbackResolvers: ['spotify'], resolverOrder: ['spotify'] },
      allResolvers: [{ id: 'spotify', name: 'Spotify', color: '#1db954', play() {} }],
    }));
    // The icons (right-aligned in their column), then the duration last.
    expect(row).toMatch(/<div class="relative"[^>]*>(?:(?!<\/div>).)*<\/button><\/span><\/div><span class="text-right tabular-nums flex-shrink-0"[^>]*>3:20<\/span>/);
    // One icon (20px) ends at the column's right edge.
    expect(row).toContain('translateX(calc(max(0px, var(--source-col, 140px) - 20px) + 0px))');
    const ph = renderToStaticMarkup(React.createElement(TrackRowSkeleton, { duration: true }));
    expect(ph.indexOf('gap-1 justify-end')).toBeLessThan(ph.lastIndexOf('width:50px'));
  });
});

describe('the source icon column fits the user\'s services', () => {
  const { sourceColumnWidth, SOURCE_COLUMN } = require('../../src/renderer/components/track-lists');
  test('24px per playable service, at least two, at most 140', () => {
    expect(sourceColumnWidth(['spotify', 'soundcloud'])).toBe(44);
    expect(sourceColumnWidth(['a', 'b', 'c'])).toBe(68);
    expect(sourceColumnWidth([])).toBe(44);
    expect(sourceColumnWidth(['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toBe(140);
    expect(SOURCE_COLUMN).toBe('var(--source-col, 140px)');
    const app = require('../helpers/renderer-source').appWithPages(); // app.js and the pages moved out of it (#1451)
    expect(app).toContain("style: { '--source-col': `${sourceColumnWidth(playbackResolvers)}px` }");
  });
});

describe('every track list and card grid loads with the shared placeholders', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', f), 'utf8');
  const app = require('../helpers/renderer-source').appWithPages(); // app.js and the pages moved out of it (#1451)
  test('track lists: TrackRowSkeleton, in the rows\' columns', () => {
    expect(app).toMatch(/TrackRowSkeleton, \{ key: `history-skeleton-\$\{i\}`, index: i, duration: true, cells: \[\{ key: 'album' \}, \{ key: 'when', width: '80px', align: 'right' \}\] \}/);
    expect(app).toMatch(/TrackRowSkeleton, \{ key: `top-track-skeleton-\$\{i\}`, index: i, duration: true, cells: \[\{ key: 'album' \}, \{ key: 'plays', width: '80px', align: 'right' \}\] \}/);
    expect(app).toMatch(/TrackRowSkeleton, \{ key: `track-skeleton-\$\{i\}`, index: i, duration: true \}/); // the pending playlist view
    // An album's tracklist: an artist column only on a compilation, as its rows have.
    expect(read('components/cards.js')).toMatch(/TrackRowSkeleton, \{ key: `track-skeleton-\$\{i\}`, index: i, duration: true, showArtist: compilationLayout \}/);
  });
  test('card grids: CardSkeleton, in the real grid and count', () => {
    expect(app).toMatch(/CardSkeleton, \{ key: `album-skeleton-\$\{i\}`, index: i, lines: 2 \}/); // History's top albums
    expect(app).toMatch(/CardSkeleton, \{ key: `playlist-skeleton-\$\{i\}`, index: i, lines: 1 \}/);
    expect(app).toMatch(/CardSkeleton, \{ key: `trailing-skeleton-\$\{i\}`, index: i, lines: 1 \}/);
    expect(app).toMatch(/CardSkeleton, \{ key: `skeleton-\$\{i\}`, index: i, lines: 2 \}/); // Fresh Drops
    expect(read('components/artist-page.js')).toMatch(/className: 'card-grid gap-x-4 gap-y-5'\s*\},\s*Array\.from\(\{ length: 10 \}\)\.map\(\(_, i\) =>\s*React\.createElement\(CardSkeleton/);
    const search = read('components/search-page.js');
    expect(search).toMatch(/Array\(getItemsPerRow\(140\)\)\.fill\(null\)/); // the tracks row's real count
    expect(search).not.toMatch(/getItemsPerRow\(110\)|getItemsPerRow\(150\)/);
  });
  test('History reads when a listen was played from the field it carries', () => {
    expect(app).toContain("formatTimeAgo(track.playedAt || track.timestamp)");
    expect(app).not.toContain('formatTimeAgo(track.timestamp)');
  });
});

describe('artist grids load with the shared artist card placeholder', () => {
  global.React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { ArtistCard, ArtistCardSkeleton } = require('../../src/renderer/components/artist-card');
  test('ArtistCardSkeleton has the card\'s box, photo and name line', () => {
    const card = renderToStaticMarkup(React.createElement(ArtistCard, { artist: { id: 'a', name: 'A' } }));
    const ph = renderToStaticMarkup(React.createElement(ArtistCardSkeleton, {}));
    for (const css of ['background-color:var(--card-bg);box-shadow:var(--card-shadow)']) {
      expect(card).toContain(css);
      expect(ph).toContain(css);
    }
    expect(ph).toContain('class="aspect-square shimmer-light animate-shimmer"');
    expect(ph).toContain('class="p-3"');
  });
  test('the artist page\'s related artists, History\'s top artists and Search use it', () => {
    const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', f), 'utf8');
    expect(read('components/artist-page.js')).toMatch(/loadingRelated && filteredArtists\.length === 0 && React\.createElement\('div'[\s\S]{0,300}ArtistCardSkeleton/);
    expect(read('components/history-page.js')).toMatch(/ArtistCardSkeleton, \{ key: `artist-skeleton-\$\{i\}`, index: i, lines: 2 \}/);
    expect(read('components/search-page.js')).toMatch(/ArtistCardSkeleton, \{ key: `artist-skeleton-\$\{i\}`, index: i \}/);
  });
});

test('a friend\'s page loads with each tab\'s own placeholders, not a lone spinner', () => {
  const app = require('../helpers/renderer-source').appWithPages(); // app.js and the pages moved out of it (#1451)
  const i = app.indexOf('friendHistoryLoading && (friendHistoryTab');
  expect(i).toBeGreaterThan(-1);
  const block = app.slice(i, i + 1200);
  expect(block).toContain('CardSkeleton');
  expect(block).toContain('ArtistCardSkeleton');
  expect(block).toContain('TrackRowSkeleton');
  expect(app).not.toMatch(/friendHistoryLoading && React\.createElement\('div', \{ className: 'flex items-center justify-center py-12/);
});

describe('concert list skeletons match their rows (components/concert-skeletons.js)', () => {
  const skel = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'components', 'concert-skeletons.js'), 'utf8');
  const artist = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'components', 'artist-page.js'), 'utf8');
  test("the Concerts page's row: 100px date column, 100×100 photo, 100px Tickets column", () => {
    expect(app).toMatch(/className: 'flex flex-col items-center justify-center text-center flex-shrink-0 px-4',\s*style: \{ minWidth: '100px' \}/);
    expect(app).toContain("style: { width: '100px', height: '100px', alignSelf: 'stretch' }");
    expect(skel).toContain("style: { minWidth: '100px' } }, e(DateBars)");
    expect(skel).toContain("style: { width: '100px', height: '100px', borderRadius: 0 }");
    expect(skel).toContain("style: { width: '100px' } },");
    expect(app).toContain("React.createElement(ConcertListSkeleton, { count: 8, photo: true })");
  });
  test("an artist's On tour row: padded, 56px date column; no lone spinner, no \"0 upcoming concerts\" while loading", () => {
    expect(artist).toContain("className: 'flex items-center gap-4 p-4 rounded-xl border cursor-default group bg-surface-card border-line-light'");
    expect(artist).toMatch(/style: \{ minWidth: '56px' \}/);
    expect(skel).toContain("style: { minWidth: '56px' } }, e(DateBars)");
    expect(artist).toContain("events.length === 0 && (artistConcertsLoading || !artistConcertsLoaded) && React.createElement(ConcertListSkeleton, { count: 4 })");
    expect(artist).not.toContain("'Loading concerts…'");
    expect(artist).toContain("events.length === 0 ? 'Upcoming concerts' : countOf(events.length, 'upcoming concert')");
  });
});

describe("the playbar's now-playing block keeps its three lines' height", () => {
  global.React = global.React || require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { PlaybarLineSkeleton, PLAYBAR_LINES } = require('../../src/renderer/components/playbar-skeleton');
  const app = require('../helpers/renderer-source').appWithPages(); // app.js and the pages moved out of it (#1451)

  test('each line is its real height: title 20px, artist 16px, source 20px', () => {
    expect(PLAYBAR_LINES.title.height).toBe(20);
    expect(PLAYBAR_LINES.artist.height).toBe(16);
    expect(PLAYBAR_LINES.source.height).toBe(20);
    for (const line of ['title', 'artist', 'source']) {
      expect(renderToStaticMarkup(React.createElement(PlaybarLineSkeleton, { line }))).toContain(`height:${PLAYBAR_LINES[line].height}px`);
    }
    // The source picker's own row is the same 20px.
    expect(app).toMatch(/return React\.createElement\('div', \{ className: 'flex items-center gap-1\.5', style: \{ height: '20px' \} \}/);
  });

  test('the skeleton has all three lines, and a track without its source yet keeps line 3', () => {
    expect(app).toMatch(/PlaybarLineSkeleton, \{ line: 'title'[\s\S]{0,200}PlaybarLineSkeleton, \{ line: 'artist'[\s\S]{0,200}PlaybarLineSkeleton, \{ line: 'source'/);
    expect(app).toContain("return React.createElement(PlaybarLineSkeleton, { line: 'source', shimmer: true, blank: !(trackLoading || loadingTrack) });");
    const blank = renderToStaticMarkup(React.createElement(PlaybarLineSkeleton, { line: 'source', blank: true }));
    expect(blank).toContain('height:20px');
    expect(blank).not.toContain('rounded');
  });
});
