/**
 * A stream that never starts, a server that can't be reached, and the one
 * live re-resolve after every source failed (#1810, mobile's
 * SourceFallbackSession).
 *
 * The engine's handlePlay is driven under Node with a fake <audio>, a fake
 * fetch for the probe (lib/stream-url-probe.js) and a fake resolveTrack, the
 * way local-capability.test.js drives it. The rules themselves are pinned in
 * play-failure.test.js; this file checks the engine follows them.
 */

const { PLAY_START_FAILED_MESSAGE, PRE_PLAY_STALL_TIMEOUT_MS, unreachableStreamServerMessage } = require('../../src/renderer/lib/play-failure');

class FakeAudio {
  constructor() {
    this.src = '';
    this.volume = 1;
    this.paused = true;
    this.error = null;
    this.listeners = {};
    this.playImpl = null;
    FakeAudio.created.push(this);
  }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  removeEventListener() {}
  removeAttribute(name) { if (name === 'src') this.src = ''; }
  load() {}
  play() {
    if (FakeAudio.nextPlay) return FakeAudio.nextPlay(this);
    this.paused = false;
    return Promise.resolve();
  }
  pause() { this.paused = true; }
  fire(type) { for (const fn of this.listeners[type] || []) fn({ target: this }); }
}
FakeAudio.created = [];
FakeAudio.nextPlay = null;

const STREAM_URL = 'https://music.example/rest/stream?id=1';

function makeEngine({ resolvers, active, probeStatus = 200, resolveTrack = async () => ({}) }) {
  global.React = require('react');
  global.window = {
    ConfidenceScoring: { normalizeStr: (s) => s, validateResolvedTrack: () => true, MIN_CONFIDENCE_THRESHOLD: 0.6 },
    electron: {},
  };
  global.Audio = FakeAudio;
  global.MediaError = { MEDIA_ERR_NETWORK: 2, MEDIA_ERR_DECODE: 3, MEDIA_ERR_SRC_NOT_SUPPORTED: 4 };
  global.fetch = jest.fn(async () => ({ status: probeStatus, headers: { get: () => 'audio/mpeg' } }));
  if (typeof global.navigator === 'undefined' || global.navigator.onLine === false) {
    Object.defineProperty(global, 'navigator', { value: { onLine: true }, configurable: true });
  }
  const { usePlaybackEngine } = require('../../src/renderer/hooks/use-playback-engine.js');
  const ReactDOMServer = require('react-dom/server');

  const refs = {};
  const ref = (name, current = null) => (refs[name] = refs[name] || { current });
  const noop = () => {};
  const loose = (explicit) => new Proxy(explicit, {
    get(target, name) {
      if (name in target) return target[name];
      if (typeof name !== 'string') return undefined;
      if (name.endsWith('Ref') || name === 'trackNeedsExplicitStart') return ref(name);
      return noop;
    },
  });

  const findLoadedResolver = (id) => resolvers.find((r) => r.id === id);
  const playCalls = [];
  const handlePlayCalls = [];
  const toasts = [];
  const dialogs = [];
  const audioRef = { current: null };
  const ctx = {
    resolvers: loose({
      loadedResolversRef: ref('loadedResolversRef', resolvers),
      activeResolversRef: ref('activeResolversRef', active),
      resolverOrderRef: ref('resolverOrderRef', active),
      resolverBlocklistRef: ref('resolverBlocklistRef', []),
      resolverConfigCache: ref('resolverConfigCache', {}),
      getResolverConfigRef: ref('getResolverConfigRef', async () => ({})),
      resolveTrackRef: ref('resolveTrackRef', resolveTrack),
      confidenceForSourceRef: ref('confidenceForSourceRef', () => 1),
      isHtml5StreamResolver: (id) => !!findLoadedResolver(id)?.capabilities?.html5Stream,
      isWidevineResolver: () => false,
      isLocalResolver: () => false,
      findLoadedResolver,
      usesSharedAudio: (id) => !!findLoadedResolver(id)?.capabilities?.html5Stream,
      embedPlayerKind: () => null,
      startAutoAdvancePollingRef: ref('startAutoAdvancePollingRef', noop),
    }),
    enrichment: loose({
      trackSources: {},
      getCachedAlbumArtRef: ref('getCachedAlbumArtRef', () => null),
      getAlbumArtRef: ref('getAlbumArtRef', async () => null),
    }),
    ui: loose({
      showToastRef: ref('showToastRef', (...args) => toasts.push(args)),
      showConfirmDialog: (d) => dialogs.push(d),
      skipUnplayablePromptRef: ref('skipUnplayablePromptRef', false),
    }),
    scheduling: loose({}),
  };
  const params = loose({
    volume: loose({ volumeRef: ref('volumeRef', 50), isMutedRef: ref('isMutedRef', false), resolverVolumeOffsets: {}, getEffectiveVolume: (v) => v }),
    queue: loose({ currentTrack: null, playHistoryRef: ref('playHistoryRef', []), currentQueueRef: ref('currentQueueRef', []) }),
    ctx,
    audioRef,
    spotifyToken: null,
    extensionConnected: false,
    audioContext: null,
    spinoffMode: false,
    spinoffSourceTrack: null,
    listenAlongFriend: null,
    pendingStartPositionRef: ref('pendingStartPositionRef', null),
    handlePlayRef: { current: (t) => handlePlayCalls.push(t) },
  });

  let engine;
  const Probe = () => { engine = usePlaybackEngine(params); return null; };
  ReactDOMServer.renderToStaticMarkup(global.React.createElement(Probe));
  for (const r of resolvers) {
    if (!r.capabilities.html5Stream) r.play = jest.fn(async (track) => { playCalls.push({ id: r.id, track }); return true; });
  }
  return { engine, audioRef, playCalls, handlePlayCalls, toasts, dialogs };
}

const server = () => ({
  id: 'myserver', name: 'My Server',
  capabilities: { resolve: true, stream: true, html5Stream: true },
  getStreamUrl: jest.fn(async () => STREAM_URL),
});
const other = (id = 'other') => ({ id, name: 'Other', capabilities: { resolve: true, stream: true } });
const src = { title: 'Song', artist: 'Band', confidence: 1 };
const track = (sources) => ({ id: 't1', title: 'Song', artist: 'Band', album: 'LP', sources });
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

describe('handlePlay: a stream that fails before it plays (#1810)', () => {
  let spies;
  beforeEach(() => {
    FakeAudio.created = [];
    FakeAudio.nextPlay = null;
    spies = ['log', 'warn', 'error'].map((m) => jest.spyOn(console, m).mockImplementation(() => {}));
  });
  afterEach(() => {
    spies.forEach((s) => s.mockRestore());
    jest.useRealTimers();
    FakeAudio.nextPlay = null;
  });

  test(`no audio in ${PRE_PLAY_STALL_TIMEOUT_MS / 1000} s: the load is stopped and the next source plays`, async () => {
    jest.useFakeTimers();
    FakeAudio.nextPlay = () => new Promise(() => {}); // the server takes the connection and sends nothing
    const e = makeEngine({ resolvers: [server(), other()], active: ['myserver', 'other'] });
    const playing = e.engine.handlePlay(track({ myserver: src, other: src }));
    await jest.advanceTimersByTimeAsync(PRE_PLAY_STALL_TIMEOUT_MS - 500);
    expect(e.playCalls).toEqual([]); // still waiting, nothing else yet
    await jest.advanceTimersByTimeAsync(1000);
    await playing;
    await settle();
    expect(e.audioRef.current.src).toBe(''); // stopped, without an error event
    expect(e.playCalls.map((c) => c.id)).toEqual(['other']);
    expect(e.dialogs).toEqual([]);
  });

  test('no audio and no other source: one look-up without the server, then its message', async () => {
    jest.useFakeTimers();
    FakeAudio.nextPlay = () => new Promise(() => {});
    const resolveTrack = jest.fn(async () => ({}));
    const e = makeEngine({ resolvers: [server(), other()], active: ['myserver', 'other'], resolveTrack });
    const playing = e.engine.handlePlay(track({ myserver: src }));
    await jest.advanceTimersByTimeAsync(PRE_PLAY_STALL_TIMEOUT_MS + 500);
    await playing;
    await settle();
    expect(resolveTrack).toHaveBeenCalledTimes(1);
    expect(resolveTrack.mock.calls[0][2]).toMatchObject({ forceRefresh: true, forceResolvers: ['other'] });
    expect(e.dialogs).toEqual([]);
    expect(e.toasts.map(([m]) => m)).toContain(unreachableStreamServerMessage('My Server'));
  });

  test('the look-up finds another source: it plays at once, with no second tap', async () => {
    jest.useFakeTimers();
    FakeAudio.nextPlay = () => new Promise(() => {});
    const resolveTrack = jest.fn(async () => ({ other: src }));
    const e = makeEngine({ resolvers: [server(), other()], active: ['myserver', 'other'], resolveTrack });
    const playing = e.engine.handlePlay(track({ myserver: src }));
    await jest.advanceTimersByTimeAsync(PRE_PLAY_STALL_TIMEOUT_MS + 500);
    await playing;
    await settle();
    expect(e.playCalls.map((c) => c.id)).toEqual(['other']);
    expect(e.playCalls[0].track).toBeDefined();
    expect(e.toasts.map(([m]) => m)).not.toContain(PLAY_START_FAILED_MESSAGE);
  });

  test.each([502, 503, 504])('a gateway %i: the next source plays, the stream is never loaded, nothing is re-asked', async (status) => {
    const myServer = server();
    const resolveTrack = jest.fn(async () => ({}));
    const e = makeEngine({ resolvers: [myServer, other()], active: ['myserver', 'other'], probeStatus: status, resolveTrack });
    await e.engine.handlePlay(track({ myserver: src, other: src }));
    await settle();
    expect(e.playCalls.map((c) => c.id)).toEqual(['other']);
    expect(FakeAudio.created.every((a) => a.src !== STREAM_URL)).toBe(true);
    // A server that is down is not a stale source: one stream URL, no re-ask.
    expect(myServer.getStreamUrl).toHaveBeenCalledTimes(1);
    expect(resolveTrack).not.toHaveBeenCalled();
  });

  test('a connection error before a note plays: the next source, not an error dialog', async () => {
    FakeAudio.nextPlay = (el) => {
      el.error = { code: 2 };
      el.fire('error');
      return Promise.reject(new Error('network'));
    };
    const e = makeEngine({ resolvers: [server(), other()], active: ['myserver', 'other'] });
    await e.engine.handlePlay(track({ myserver: src, other: src }));
    await settle();
    expect(e.dialogs).toEqual([]);
    // The element hands the track back to handlePlay with the server left out.
    expect(e.handlePlayCalls).toHaveLength(1);
    expect(Object.keys(e.handlePlayCalls[0].sources)).toEqual(['other']);
    expect(e.handlePlayCalls[0]._fallbackExcluded).toContain('myserver');
  });

  test('a connection that drops mid-song is not a dead source: no fallback', async () => {
    const e = makeEngine({ resolvers: [server(), other()], active: ['myserver', 'other'] });
    await e.engine.handlePlay(track({ myserver: src, other: src }));
    await settle();
    const el = e.audioRef.current;
    expect(el.src).toBe(STREAM_URL);
    el.fire('playing');
    el.error = { code: 2 };
    el.fire('error');
    await settle();
    expect(e.handlePlayCalls).toEqual([]);
  });
});

describe('resolveTrack tells the live re-resolve who could not answer (markers)', () => {
  const appSrc = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'src', 'renderer', 'app.js'), 'utf8');
  test('a report option, filled with the plug-ins that threw or ran out of time', () => {
    expect(appSrc).toContain('forceResolvers = [], report = null } = options;');
    expect(appSrc).toContain('const failed = asked.filter(id => !sources[id]);\n      if (report) report.unanswered = failed;');
  });
});
