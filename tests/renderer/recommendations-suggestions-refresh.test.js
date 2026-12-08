/**
 * @jest-environment jsdom
 *
 * The Recommendations page's Refresh — the one manual refresh for the
 * Shuffleupagus suggestions (the LLM's album and artist picks).
 *
 * The batch used to be refreshed from a Refresh icon on Home's "Albums you
 * might love" row; the 2026-11-12 Home redesign removed the row's control and
 * pointed at this page, which never had one, so for a while nothing refreshed
 * the batch by hand at all while the feature doc and the Discover setting's
 * hint both said "press Refresh". The control now sits at the right of the
 * page's filter bar: it asks Shuffleupagus alone (a provider's answers have
 * their own stale rule), it renders only when a fetch is possible (a chat
 * plug-in is on and "Share my data" is on — the gates fetchAiRecommendations
 * checks itself), and it reads busy while one runs.
 */

const fs = require('fs');
const path = require('path');

global.React = global.React || require('react');
global.ReactDOM = global.ReactDOM || require('react-dom');
global.IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = require('react-dom/client');
const { act } = require('react');

const ROOT = path.join(__dirname, '..', '..');
const app = require('../helpers/renderer-source').appWithPages(); // app.js and the pages moved out of it (#1451)
const page = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'components', 'recommendations-page.js'), 'utf8');
const { RecommendationsPage, RECOMMENDATIONS_PAGE_HANDLERS } = require('../../src/renderer/components/recommendations-page');

// The props app.js passes, stubbed down to what this page's markup reads for a
// loading page with no sections yet. Each one is the shape it has there (a ref,
// a state setter, a memo flag), so the page renders as it does in the app.
const baseProps = (overrides = {}) => ({
  addServicePlaylistToPlaylist() {},
  aiSuggestionsAvailable: true,
  albumCardActions() {},
  allResolvers: [],
  cachedServicePlaylistTracks() {},
  cancelRecommendationPlaylistPrefetch() {},
  collectionData: { tracks: [], albums: [], artists: [] },
  copyParachordLink() {},
  currentTrack: null,
  expandedSections: {},
  fetchAiRecommendations() {},
  fetchAlbumTracksFromMusicBrainz() {},
  fetchArtistData() {},
  friends: [],
  handleCollectionAlbumClick() {},
  homeData: { aiRecommendations: null },
  homeSourceColors: {},
  isPlaying: false,
  loadPlaylist() {},
  loadRecommendations() {},
  loadWeeklyJamTracks() {},
  metaServiceConfigs: {},
  metaServices: [],
  navigateToFriend() {},
  observedRowRef: { current: null },
  openServicePlaylist() {},
  pinnedFriendIds: [],
  playArtistTopTracks() {},
  playListenerTopTracks() {},
  playServicePlaylist() {},
  playTrackCollection() {},
  playTrackRow() {},
  playbackContext: null,
  playbackResolvers: [],
  prefetchRecommendationPlaylist() {},
  prefetchTopAlbumTracks() {},
  queueServicePlaylist() {},
  recommendationBrokenArtRef: { current: new Set() },
  recommendationImages: {},
  recommendationImagesWriterRef: { current: {} },
  recommendationReleaseDates: {},
  recommendationSourceFilter: 'all',
  recommendations: { sections: [], loading: true, error: null },
  recommendationsExpandedSections: {},
  recommendationsGridColumns: {},
  recommendationsHeaderCollapsed: false,
  recommendationsLoadingMore: {},
  recommendationsObserverRef: { current: null },
  recommendationsPending: [],
  recommendationsScrollContainerReady: false,
  recommendationsScrollContainerRef: { current: null },
  recommendationsTrackRowRefs: { current: {} },
  resolverLoaderRef: { current: null },
  resolverOrder: [],
  setActiveView() {},
  setHomeData() {},
  setRecommendationSourceFilter() {},
  setRecommendationsHeaderCollapsed() {},
  setRecommendationsScrollContainerReady() {},
  setSelectedResolver() {},
  setSettingsTab() {},
  showToast() {},
  toggleRecommendationSection() {},
  topAlbumTracksCache: {},
  trackRowDrag() {},
  trackSources: {},
  lookingSources: {},
  weeklyJamCovers: {},
  ...overrides,
});

// A mounted page: the host element, the button (the page's only Refresh), and
// a way to re-render it with new props, as a state change in app.js would.
const mounted = new Set();
const mount = (overrides = {}) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  let props = baseProps(overrides);
  act(() => root.render(React.createElement(RecommendationsPage, props)));
  const button = () => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Refresh') || null;
  const setProps = (next) => {
    props = { ...props, ...next };
    act(() => root.render(React.createElement(RecommendationsPage, props)));
  };
  const done = () => { mounted.delete(done); act(() => root.unmount()); host.remove(); };
  mounted.add(done);
  return { host, button, setProps, done };
};

// A failing assertion must not leave a root mounted behind it.
afterEach(() => { for (const done of [...mounted]) done(); });

describe('the Recommendations page Refresh', () => {
  test('renders at the right of the filter bar when a fetch is possible', () => {
    const { host, button, done } = mount();
    const el = button();
    expect(el).not.toBeNull();
    // The bar's own row: the chips, then Fresh Drops' spacer, then the button.
    const bar = el.parentElement;
    expect(bar.className).toContain('flex items-center px-6 py-3');
    expect(bar.querySelector('[aria-label="Filter recommendations by source"]')).not.toBeNull();
    expect([...bar.children].indexOf(el)).toBe(bar.children.length - 1);
    // It says what it refreshes: the page's service sections do not refresh.
    expect(el.getAttribute('data-tooltip')).toBe('Ask Shuffleupagus for new suggestions');
    expect(el.hasAttribute('aria-busy')).toBe(false);
    expect(host.textContent).not.toContain('Shuffleupagus had nothing new');
    done();
  });

  test('a press asks Shuffleupagus, and only Shuffleupagus', () => {
    const calls = [];
    const { button, done } = mount({
      fetchAiRecommendations: (opts) => { calls.push(opts); },
      loadRecommendations: () => { calls.push('loadRecommendations'); },
    });
    act(() => button().click());
    // `manual` is what earns the person a toast when nothing comes back; the
    // providers are never re-asked from here.
    expect(calls).toEqual([{ manual: true }]);
    done();
  });

  test('is absent when nothing could be fetched', () => {
    // No chat plug-in, or "Share my data" off: fetchAiRecommendations would
    // return at once, so a button there could only ever do nothing.
    const { button, done } = mount({ aiSuggestionsAvailable: false });
    expect(button()).toBeNull();
    done();
  });

  test('appears and disappears as the gates are toggled (a memo prop, not a ref)', () => {
    const { button, setProps, done } = mount({ aiSuggestionsAvailable: false });
    expect(button()).toBeNull();
    setProps({ aiSuggestionsAvailable: true });
    expect(button()).not.toBeNull();
    setProps({ aiSuggestionsAvailable: false });
    expect(button()).toBeNull();
    done();
  });

  test('reads busy while a batch is being fetched, and cannot be pressed again', () => {
    const calls = [];
    const { button, setProps, done } = mount({ fetchAiRecommendations: (opts) => { calls.push(opts); } });
    setProps({
      homeData: { aiRecommendations: { albums: [{ title: 'A', artist: 'B' }], artists: [], loading: true } },
    });
    const el = button();
    expect(el.getAttribute('aria-busy')).toBe('true');
    expect(el.disabled).toBe(true);
    // The busy spinner stands in for the refresh glyph rather than doubling it.
    expect(el.querySelector('[data-icon="Spinner"]')).not.toBeNull();
    expect(el.querySelector('[data-icon="RefreshCw"]')).toBeNull();
    act(() => el.click());
    expect(calls).toEqual([]);
    done();
  });

  test('sits in the bar with no source configured answered yet (its own loading state)', () => {
    // No sections yet, the page still loading: nothing to filter, the action
    // still there. (The bar itself is hidden with NO source configured at all
    // — the connect state; an AI plug-in plus sharing is a source, so that
    // state and an available fetch cannot co-occur today.)
    const loading = mount();
    expect(loading.button()).not.toBeNull();
    loading.done();
    const { button, done } = mount({ recommendations: { sections: [], loading: false, error: 'not_configured' } });
    expect(button()).toBeNull();
    done();
  });
});

describe('wiring', () => {
  test('fetchAiRecommendations reaches the page as a stable handler', () => {
    expect(RECOMMENDATIONS_PAGE_HANDLERS).toContain('fetchAiRecommendations');
    const i = app.indexOf('const recommendationsPageHandlers = useStableHandlers({');
    expect(i).toBeGreaterThan(-1);
    const hook = app.slice(i, app.indexOf('});', i));
    expect(hook).toContain('fetchAiRecommendations,');
    // The availability flag rides on the page's props (page-memo.test.js pins
    // that the page destructures exactly what the call site passes).
    expect(app).toMatch(/activeView === 'recommendations' && React\.createElement\(RecommendationsPage, \{[\s\S]*?\n {10}aiSuggestionsAvailable,/);
  });

  test('the availability prop is the same two gates the fetch itself checks', () => {
    const i = app.indexOf('const aiSuggestionsAvailable = useMemo(');
    expect(i).toBeGreaterThan(-1);
    expect(app.slice(i, app.indexOf(');', i))).toMatch(/homeChatAvailable && aiIncludeHistory/);
    const flow = app.slice(app.indexOf('const fetchAiRecommendations = async'));
    expect(flow.slice(0, 800)).toContain('if (!hasEnabledChat || !aiIncludeHistoryRef.current) return;');
  });

  test('a press is told what came of it; a visit is not', () => {
    const flow = app.slice(app.indexOf('const fetchAiRecommendations = async'));
    const body = flow.slice(0, flow.indexOf('\n  };'));
    // Only the manual path speaks (a visiting page's fetch has nobody waiting
    // on it, and Home would toast on every visit with the setting on).
    expect(body).toMatch(/if \(manual\) \{[\s\S]*showToast\('Couldn’t finish getting new suggestions\. Try again in a bit\.', 'error'\)/);
    expect(body).toMatch(/showToast\('Shuffleupagus had nothing new to suggest\./);
  });

  test('an answer with nothing new leaves the batch on screen, artists included', () => {
    const flow = app.slice(app.indexOf('const fetchAiRecommendations = async'));
    const body = flow.slice(0, flow.indexOf('\n  };'));
    // Artists arrive before the albums are validated; an empty list used to
    // replace them and empty the row.
    expect(body).toMatch(/if \(artists\.length > 0\) \{\s*setHomeData\(prev => \(\{/);
    // Albums keep the previous batch the same way.
    expect(body).toContain('albums: freshAlbums.length > 0 ? freshAlbums : (prev.aiRecommendations?.albums || []),');
    // And the press's own bookkeeping counts both halves.
    expect(body).toContain("showToast('Shuffleupagus had nothing new to suggest. Try again in a bit.');");
    expect(body).toMatch(/freshAlbums\.length === 0 && freshArtists\.length === 0/);
  });

  test('the page asks with no provider reload and no decision gate', () => {
    const i = page.indexOf('aiSuggestionsAvailable && React.createElement(Button, {');
    expect(i).toBeGreaterThan(-1);
    const call = page.slice(i, page.indexOf('})(),', i));
    expect(call).toContain('onClick: () => fetchAiRecommendations({ manual: true })');
    expect(call).not.toContain('loadRecommendations');
    expect(call).not.toContain('shouldAutoRefreshHomeSuggestions');
  });
});
