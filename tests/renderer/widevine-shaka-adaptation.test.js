// widevine-shaka-adaptation.test.js — vendor-pinned regression tests for the
// ABR candidate set (#1243: "Amazon: does adaptive at Max ever reach FLAC?").
//
// These drive the ACTUAL vendored bundle (vendor/shaka-player.compiled.js —
// UMD, loadable under plain Node) because the behavior they pin lives in
// minified vendor code, not in anything we own:
//
//   1. shaka.media.AdaptationSet (the object the choice criteria's create()
//      returns) rejects variants whose `groupId` differs from the anchor's.
//      With manifest.enableAudioGroups:true (the default), the DASH parser
//      stamps every stream with its AdaptationSet's id as groupId — and
//      Amazon's stereo rungs ride family-pure AdaptationSets (a set never
//      mixes codec families; live capture: "three opus plus two FLAC
//      renditions across five adaptation sets"). The set is therefore ONE
//      family, anchored on the first variant the criteria filters leave (an
//      opus rung for Amazon's manifest order): with group ids present, the
//      ABR candidate set NEVER contains FLAC, whatever the bandwidth
//      estimate. This is why adaptive at Max settled on opus 326k while
//      locked plays crossed families fine (selectVariantTrack crosses
//      adaptation sets directly).
//   2. With enableAudioGroups:false (what widevine-player configures before
//      load), DASH assigns no groupId and — on a smooth-codec-switch
//      platform (SourceBuffer.changeType, present in Electron) — the set
//      spans the stereo families. The 6-channel ec-3 and channel-less
//      mha/mhm spatial rungs stay excluded by AdaptationSet's channel
//      guard, so the spatial opt-in keeps its own locked path.
//   3. The SimpleAbrManager over the spanning set: estimate windows pick
//      FLAC on a good link, top opus on a weak one, and the tier ceilings
//      hold — the corridor behavior the quality setting promises.
//
// If a shaka upgrade changes any of this, these tests fail and force a
// re-read of the new vendor's adaptation-set handling before the fix
// silently regresses.

'use strict';

// Fake a smooth-codec-switch platform BEFORE the bundle loads: the default
// codecSwitchingStrategy (and the AdaptationSet strict flag) keys on
// SourceBuffer.prototype.changeType, which Node lacks. Electron has it —
// this is what the renderer actually runs on.
globalThis.SourceBuffer = globalThis.SourceBuffer || function SourceBuffer() {};
if (!globalThis.SourceBuffer.prototype.changeType) {
  globalThis.SourceBuffer.prototype.changeType = function changeType() {};
}

const shaka = require('../../vendor/shaka-player.compiled.js');
const {
  shakaPlaybackConfig, normalizeDashCodecSpellings, variantPlayable
} = require('../../src/renderer/lib/widevine-quality');

// The live variant table observed 2026-10 for an HD-tier account (Get Lucky)
// — tests/resolver/amazon-music-logic.test.js LIVE_REPS. Stereo families
// only for the ABR set (the spatial rungs are here to prove they stay OUT).
function amazonVariant(id, codecs, bandwidth, channels, groupId) {
  return {
    id, bandwidth, primary: true, language: 'und', roles: [],
    allowedByApplication: true, allowedByKeySystem: true,
    audio: { codecs, channelsCount: channels, roles: [], language: 'und', bandwidth, spatialAudio: false, mimeType: 'audio/mp4', groupId },
    video: null
  };
}
const GROUPED = (id, codecs, bandwidth, channels, group) => amazonVariant(id, codecs, bandwidth, channels, `set-${group}`);
const UNGROUPED = (id, codecs, bandwidth, channels) => amazonVariant(id, codecs, bandwidth, channels, null);

// What the manifest produces today: one AdaptationSet per codec family
// ("three opus plus two FLAC renditions across five adaptation sets"), the
// opus set listed first.
const ROSTER_WITH_GROUP_IDS = [
  GROUPED(1, 'opus', 53059, 2, 'opus'),
  GROUPED(2, 'opus', 197343, 2, 'opus'),
  GROUPED(3, 'opus', 325595, 2, 'opus'),
  GROUPED(4, 'opus', 53059, 2, 'opus'),
  GROUPED(5, 'opus', 165280, 2, 'opus'),
  GROUPED(6, 'flac', 1062133, 2, 'flac'),
  GROUPED(7, 'flac', 1902230, 2, 'flac'),
  GROUPED(8, 'ec-3', 768000, 6, 'ec3'),
  GROUPED(9, 'mha1.0x0e', 1612557, null, 'mpegh')
];
// enableAudioGroups:false — DASH assigns no groupId.
const ROSTER_WITHOUT_GROUP_IDS = [
  UNGROUPED(1, 'opus', 53059, 2),
  UNGROUPED(2, 'opus', 197343, 2),
  UNGROUPED(3, 'opus', 325595, 2),
  UNGROUPED(4, 'opus', 53059, 2),
  UNGROUPED(5, 'opus', 165280, 2),
  UNGROUPED(6, 'flac', 1062133, 2),
  UNGROUPED(7, 'flac', 1902230, 2),
  UNGROUPED(8, 'ec-3', 768000, 6),
  UNGROUPED(9, 'mha1.0x0e', 1612557, null)
];

// The choice criteria, configured exactly the way the vendor's load path
// does (fresh criteria from the default factory, wide audio fields).
function freshCriteria() {
  const cfg = shaka.util.PlayerConfiguration.createDefault();
  const crit = cfg.adaptationSetCriteriaFactory();
  crit.configure({
    language: cfg.preferredAudioLanguage, role: cfg.preferredAudioRole, videoRole: cfg.preferredVideoRole,
    channelCount: 0, hdrLevel: cfg.preferredVideoHdrLevel, spatialAudio: cfg.preferSpatialAudio,
    videoLayout: cfg.preferredVideoLayout, audioLabel: cfg.preferredAudioLabel, videoLabel: cfg.preferredVideoLabel,
    codecSwitchingStrategy: cfg.mediaSource.codecSwitchingStrategy,
    audioCodec: '', activeAudioCodec: '', activeAudioChannelCount: 0,
    preferredAudioCodecs: cfg.preferredAudioCodecs, preferredAudioChannelCount: cfg.preferredAudioChannelCount
  });
  return { crit, cfg };
}

const familiesOf = (roster) => Array.from(new Set(roster.map((v) => v.audio.codecs)));

describe('the ABR candidate set (vendored shaka 4.16.55)', () => {
  test('the platform fake holds: smooth codec switching is on (Electron parity)', () => {
    const { cfg } = freshCriteria();
    expect(cfg.mediaSource.codecSwitchingStrategy).toBe('smooth');
  });

  test('with group ids (enableAudioGroups:true — the #1243 shape): the set is ONE family, opus — FLAC never enters, no matter the estimate', () => {
    const { crit } = freshCriteria();
    const set = Array.from(crit.create(ROSTER_WITH_GROUP_IDS).values());
    expect(familiesOf(set)).toEqual(['opus']);
  });

  test('without group ids (enableAudioGroups:false): the set spans the stereo families and keeps the spatial rungs out', () => {
    const { crit } = freshCriteria();
    const set = Array.from(crit.create(ROSTER_WITHOUT_GROUP_IDS).values());
    expect(familiesOf(set).sort()).toEqual(['flac', 'opus']);
    // The 6-channel ec-3 and channel-less mha1 rungs are rejected by the
    // channel guard — spatial stays a locked, opt-in path.
    expect(set.map((v) => v.audio.codecs)).not.toContain('ec-3');
    expect(set.map((v) => v.audio.codecs)).not.toContain('mha1.0x0e');
  });

  test('a selectVariantTrack-narrowed criteria (audioCodec) still confines to the selected family — why the re-anchor exists', () => {
    const { crit, cfg } = freshCriteria();
    // The vendor's selectVariantTrack re-configures the criteria onto the
    // selected rung's codec; this is the shape that leaves behind.
    crit.configure({
      language: 'und', role: '', videoRole: '', channelCount: 2, hdrLevel: 'AUTO',
      spatialAudio: false, videoLayout: '', audioLabel: '', videoLabel: '',
      codecSwitchingStrategy: cfg.mediaSource.codecSwitchingStrategy,
      audioCodec: 'opus', activeAudioCodec: 'opus', activeAudioChannelCount: 2,
      preferredAudioCodecs: [], preferredAudioChannelCount: 2
    });
    const set = Array.from(crit.create(ROSTER_WITHOUT_GROUP_IDS).values());
    expect(familiesOf(set)).toEqual(['opus']);
  });
});

describe('the ABR manager over the spanning set (tier corridors, real SimpleAbrManager)', () => {
  const { crit, cfg } = freshCriteria();
  const set = Array.from(crit.create(ROSTER_WITHOUT_GROUP_IDS).values());

  // Stream `rounds` × 4s segments of the active rung at linkMbps with a
  // 100ms round trip, letting the manager choose between rounds — the
  // vendor's segmentDownloaded → Gg tick, minus the timer.
  function settle({ linkMbps, ceiling, seed }) {
    const mgr = new shaka.abr.SimpleAbrManager();
    const abr = structuredClone(cfg.abr);
    abr.restrictions = Object.assign(structuredClone(cfg.abr.restrictions), { maxBandwidth: ceiling });
    if (seed != null) abr.defaultBandwidthEstimate = seed;
    mgr.configure(abr);
    mgr.init(() => {});
    mgr.enable();
    mgr.setVariants(set);
    let active = mgr.chooseVariant(true);
    for (let i = 0; i < 12; i++) {
      const bytes = (active.bandwidth / 8) * 4;
      const elapsed = (bytes * 8) / (linkMbps * 1e6) * 1000 + 100; // wire time + RTT
      if (elapsed >= abr.cacheLoadThreshold) mgr.segmentDownloaded(elapsed, bytes, true);
      const next = mgr.chooseVariant();
      if (next && next !== active) active = next;
    }
    return { active, estimate: mgr.getBandwidthEstimate() };
  }

  test('max + adaptive on a 10 Mbps link reaches FLAC Ultra (#1243)', () => {
    const { active } = settle({ linkMbps: 10, ceiling: Infinity });
    expect(active.audio.codecs).toBe('flac');
    expect(active.bandwidth).toBe(1902230);
  });

  test('max + adaptive on a weak link degrades to top opus — never a forced lossless rung', () => {
    const { active } = settle({ linkMbps: 0.6, ceiling: Infinity });
    expect(active.audio.codecs).toBe('opus');
    expect(active.bandwidth).toBe(325595);
  });

  test('tier ceilings hold over the spanning set: high 326k, standard 197k, saver 51k', () => {
    expect(settle({ linkMbps: 10, ceiling: 500000 }).active.bandwidth).toBe(325595);
    expect(settle({ linkMbps: 10, ceiling: 200000 }).active.bandwidth).toBe(197343);
    expect(settle({ linkMbps: 10, ceiling: 100000 }).active.bandwidth).toBe(53059);
  });

  test('the seed lands ON the tier rung: shakaPlaybackConfig seeds rung/0.95, and the chooser window floor is rung/0.95', () => {
    const config = shakaPlaybackConfig(
      ROSTER_WITHOUT_GROUP_IDS.map((v) => ({ id: v.id, codecs: v.audio.codecs, bandwidth: v.bandwidth })),
      'max',
      true
    );
    expect(config.seedBandwidth).toBe(Math.ceil(1902230 / 0.95));
    const mgr = new shaka.abr.SimpleAbrManager();
    const abr = structuredClone(cfg.abr);
    abr.defaultBandwidthEstimate = config.seedBandwidth;
    mgr.configure(abr);
    mgr.init(() => {});
    mgr.setVariants(set);
    const firstPick = mgr.chooseVariant(true);
    expect(firstPick.audio.codecs).toBe('flac');
    expect(firstPick.bandwidth).toBe(1902230); // ON the tier rung, not one below
  });
});

// The flag, end to end: a real DashParser run over a two-AdaptationSet MPD
// in Amazon's shape (family-pure sets), feeding the real choice criteria. If
// a shaka upgrade renames or stops honoring manifest.enableAudioGroups, the
// parsed streams keep per-set group ids and the first test below fails —
// forcing a re-read of the new vendor before cross-family adaptive silently
// regresses.
const MPD = `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT10S" minBufferTime="PT2S">
  <Period id="0" duration="PT10S">
    <AdaptationSet id="10" contentType="audio" mimeType="audio/mp4" segmentAlignment="true">
      <Representation id="a1" codecs="opus" bandwidth="53059">
        <AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="2"/>
        <SegmentTemplate media="seg$Number$.mp4" initialization="init.mp4" duration="4" timescale="1" startNumber="1"/>
      </Representation>
    </AdaptationSet>
    <AdaptationSet id="20" contentType="audio" mimeType="audio/mp4" segmentAlignment="true">
      <Representation id="b1" codecs="fLaC" bandwidth="1062133">
        <AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="2"/>
        <SegmentTemplate media="seg$Number$.mp4" initialization="init.mp4" duration="4" timescale="1" startNumber="1"/>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

async function parseWithText(text, enableAudioGroups) {
  // Serve the MPD through a scheme plugin — under Node the bundled HttpXHR
  // plugin has no XMLHttpRequest to ride. Priority 5 + clear replaces it.
  shaka.net.NetworkingEngine.registerScheme(
    'http',
    async (uri) => ({ uri, originalUri: uri, data: new Uint8Array(Buffer.from(text, 'utf8')).buffer, headers: {}, timeMs: 10 }),
    5,
    true
  );
  const cfg = shaka.util.PlayerConfiguration.createDefault();
  const net = new shaka.net.NetworkingEngine();
  net.configure(cfg.networking);
    const parser = new shaka.dash.DashParser();
  parser.configure({ ...cfg.manifest, enableAudioGroups }, () => cfg.drm);
  const manifest = await parser.start('http://localhost/test.mpd', {
    networkingEngine: net,
    filterManifest: async () => {},
    makeTextStreamsForClosedCaptions: () => [],
    onTimelineRegionAdded: () => {},
    onEvent: () => {},
    onError: () => {},
    isLowLatencyMode: () => false,
    updateDuration: () => {},
    newDrmInfo: () => {},
    onManifestUpdated: () => {},
    getBandwidthEstimate: () => 1e6,
    onMetadata: () => {}
  });
  return { manifest, cfg };
}

async function parseWith(enableAudioGroups) {
  return parseWithText(MPD, enableAudioGroups);
}

describe('the real DashParser × the choice criteria (manifest.enableAudioGroups, end to end)', () => {
  test('enableAudioGroups:true (the default): per-set group ids — the ABR set is one family (the #1243 bug shape)', async () => {
    const { manifest, cfg } = await parseWith(true);
    expect(manifest.variants.map((v) => v.audio.groupId)).toEqual(['10', '20']);
    const crit = cfg.adaptationSetCriteriaFactory();
    crit.configure({
      language: '', role: '', videoRole: '', channelCount: 0, hdrLevel: 'AUTO', spatialAudio: false,
      videoLayout: '', audioLabel: '', videoLabel: '', codecSwitchingStrategy: cfg.mediaSource.codecSwitchingStrategy,
      audioCodec: '', activeAudioCodec: '', activeAudioChannelCount: 0,
      preferredAudioCodecs: [], preferredAudioChannelCount: 2
    });
    const set = Array.from(crit.create(manifest.variants).values());
    expect(set.map((v) => v.audio.codecs)).toEqual(['opus']); // FLAC walled off by groupId
  });

  test('enableAudioGroups:false (what widevine-player configures): no group ids — the set spans families', async () => {
    const { manifest, cfg } = await parseWith(false);
    expect(manifest.variants.map((v) => v.audio.groupId)).toEqual([null, null]);
    const crit = cfg.adaptationSetCriteriaFactory();
    crit.configure({
      language: '', role: '', videoRole: '', channelCount: 0, hdrLevel: 'AUTO', spatialAudio: false,
      videoLayout: '', audioLabel: '', videoLabel: '', codecSwitchingStrategy: cfg.mediaSource.codecSwitchingStrategy,
      audioCodec: '', activeAudioCodec: '', activeAudioChannelCount: 0,
      preferredAudioCodecs: [], preferredAudioChannelCount: 2
    });
    const set = Array.from(crit.create(manifest.variants).values());
    expect(set.map((v) => v.audio.codecs).sort()).toEqual(['fLaC', 'opus']);
  });
});

// The rendition-group refusal cache (amazon-music.md "Rendition groups") edits
// the MPD as TEXT — a whole <AdaptationSet> block removed per refused
// amz-music:trackType tier. The fixtures elsewhere are hand-built, so this is
// the end-to-end proof over the REAL capture: the plugin's actual filter (its
// _lib copy — the .axe the renderer loads, instantiated the way resolver-loader
// does), run over the real captured MPD (tests/test-utils/amazon-live-mpd.js
// — SegmentLists trimmed and the BaseURLs scrubbed, everything else verbatim:
// Period@id, BaseURL, the ContentProtection pair with cenc:pssh, SegmentList,
// the real attribute order), must leave an answer the REAL vendored DashParser
// still accepts — with exactly the two LD rungs. A regex that cut a block in
// the wrong place would die here with "Unexpected close tag" instead of
// quietly shipping a corrupt manifest.
const { loadAmazonAxe, instantiateAmazonPlugin } = require('../helpers/amazon-plugin-bridge');
const { AMAZON_LIVE_MPD } = require('../test-utils/amazon-live-mpd');
const { mpdDropRenditionGroups } = instantiateAmazonPlugin(loadAmazonAxe()).lib;

describe('the rendition-group filter × the real vendored DashParser (live capture)', () => {
  test('dropping SD+HD from the captured MPD parses, leaving exactly the two LD rungs', async () => {
    const { manifest: filtered, dropped } = mpdDropRenditionGroups(AMAZON_LIVE_MPD, ['SD', 'HD']);
    expect(dropped).toEqual(['HD', 'SD']);
    expect(filtered).not.toBe(AMAZON_LIVE_MPD);
    const { manifest } = await parseWithText(filtered, false);
    expect(manifest.variants.map((v) => [v.audio.codecs, v.audio.bandwidth]))
      .toEqual([['opus', 52988], ['opus', 164991]]);
  });

  test('the UNFILTERED capture parses too — the fixture itself is faithful', async () => {
    const { manifest } = await parseWithText(AMAZON_LIVE_MPD, false);
    expect(manifest.variants.map((v) => v.audio.bandwidth))
      .toEqual([1144652, 52988, 196992, 324994, 52988, 164991]);
  });
});

// #1741: the E-AC-3 JOC re-spelling, end to end through the REAL vendored
// parser. Amazon also tags its Atmos sets with Dolby's extension-name form
// (`codecs="ec+3"`, `mimeType="audio/eac3-joc"`, 6ch) — the shape of the live
// Android capture in the issue (386/450/770 kbps). Chromium types only
// `audio/mp4; codecs="ec-3"`, so `normalizeDashCodecSpellings` re-spells the
// MPD (the player applies it to the blob it loads — pinned in
// widevine-player.test.js). This pins the parser half: that the re-spelled
// document parses into the one family the roster/selection/probe tables read,
// and that the raw shape really is what shaka would otherwise hand them as.
const JOC_MPD = `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT10S" minBufferTime="PT2S">
  <Period id="0" duration="PT10S">
    <AdaptationSet id="20" contentType="audio" mimeType="audio/eac3-joc" segmentAlignment="true">
      <Representation id="2/0" codecs="ec+3" bandwidth="386000">
        <AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="6"/>
        <SegmentTemplate media="seg$Number$.mp4" initialization="init.mp4" duration="4" timescale="1" startNumber="1"/>
      </Representation>
      <Representation id="2/2" codecs="ec+3" bandwidth="770000">
        <AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="6"/>
        <SegmentTemplate media="seg$Number$.mp4" initialization="init.mp4" duration="4" timescale="1" startNumber="1"/>
      </Representation>
    </AdaptationSet>
    <AdaptationSet id="10" contentType="audio" mimeType="audio/mp4" segmentAlignment="true">
      <Representation id="a1" codecs="opus" bandwidth="53059">
        <AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="2"/>
        <SegmentTemplate media="seg$Number$.mp4" initialization="init.mp4" duration="4" timescale="1" startNumber="1"/>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

describe('the E-AC-3 JOC re-spelling × the real vendored DashParser (#1741)', () => {
  test('the raw capture parses as ec+3 / audio/eac3-joc — the spelling the media stack refuses', async () => {
    const { manifest } = await parseWithText(JOC_MPD, false);
    expect(manifest.variants.map((v) => v.audio.codecs)).toEqual(['ec+3', 'ec+3', 'opus']);
    expect(manifest.variants[0].audio.mimeType).toBe('audio/eac3-joc');
    // The family tables admit it under the opt-in, and the tier logic picks
    // within the rungs — the roster gate is spelling-blind, deliberately.
    expect(variantPlayable({ codecs: 'ec+3' }, true)).toBe(true);
  });

  test('after the re-spelling the parser serves `ec-3` in `audio/mp4`, and the opt-in picks the top rung', async () => {
    const normalized = normalizeDashCodecSpellings(JOC_MPD);
    expect(normalized).toContain('codecs="ec-3"');
    expect(normalized).toContain('mimeType="audio/mp4"');
    const { manifest } = await parseWithText(normalized, false);
    expect(manifest.variants.map((v) => v.audio.codecs)).toEqual(['ec-3', 'ec-3', 'opus']);
    expect(manifest.variants.map((v) => v.audio.mimeType)).toEqual(['audio/mp4', 'audio/mp4', 'audio/mp4']);
    const pick = shakaPlaybackConfig(manifest.variants.map((v) => ({
      id: v.id, codecs: v.audio.codecs, bandwidth: v.bandwidth, channelsCount: v.audio.channelsCount
    })), 'max', true, { spatial: true });
    // The top JOC rung (770k), locked — spatial is a family pin, not a band.
    expect(pick).toMatchObject({ abrEnabled: false, variantBandwidth: 770000, codecFamily: 'ec3' });
    // And the spelling is gone, not merely tolerated: this parser would have
    // accepted it (first test) — the rewrite is what makes it playable.
    expect(normalized).not.toMatch(/ec\+3|eac3-joc/);
  });
});
