/**
 * Unit and library-contract tests for mpris-player.js — Linux D-Bus MPRIS wrapper.
 *
 * Uses dependency injection (FakePlayerClass, platform, now) for deterministic
 * unit tests, plus an isolated contract test against the real
 * `@jellybrick/mpris-service` Player + PlayerInterface (stubbing only the
 * D-Bus session bus) so event names, BigInt µs units, `Position` -> `getPosition()`,
 * `CanSeek`, and `Seeked` are verified against the installed package on every OS.
 */

'use strict';

const EventEmitter = require('events');
const createMprisPlayer = require('../../mpris-player');

class FakeMprisPlayer extends EventEmitter {
  constructor(opts) {
    super();
    this.opts = opts;
    this.canPlay = false;
    this.canPause = false;
    this.canSeek = false;
    this.canGoNext = false;
    this.canGoPrevious = false;
    this.canControl = false;
    this.shuffle = false;
    this.loopStatus = 'None';
    this.playbackStatus = 'Stopped';
    this.metadata = {};
    this.seekedCalls = [];
    FakeMprisPlayer.lastInstance = this;
  }

  getPosition() {
    return 0;
  }

  seeked(posMicros) {
    this.seekedCalls.push(posMicros);
  }
}

describe('createMprisPlayer', () => {
  beforeEach(() => {
    FakeMprisPlayer.lastInstance = null;
  });

  test('returns null on non-Linux or when PlayerClass is missing', () => {
    expect(createMprisPlayer({ onControl: () => {}, PlayerClass: FakeMprisPlayer, platform: 'darwin' })).toBeNull();
    expect(createMprisPlayer({ onControl: () => {}, PlayerClass: FakeMprisPlayer, platform: 'win32' })).toBeNull();
    expect(createMprisPlayer({ onControl: () => {}, PlayerClass: null, platform: 'linux' })).toBeNull();
  });

  test('throws if onControl callback is omitted', () => {
    expect(() => createMprisPlayer({ PlayerClass: FakeMprisPlayer, platform: 'linux' })).toThrow(/onControl/);
  });

  test('canSeek starts false and follows track seekability', () => {
    const mpris = createMprisPlayer({ onControl: () => {}, PlayerClass: FakeMprisPlayer, platform: 'linux' });
    const player = FakeMprisPlayer.lastInstance;

    expect(player.canSeek).toBe(false);

    mpris.updateTrack({ id: 't1', title: 'Song', artist: 'Artist', duration: 200 });
    expect(player.canSeek).toBe(true);

    mpris.updateTrack({ id: 't1', title: 'Song', artist: 'Artist', duration: 200, canSeek: false });
    expect(player.canSeek).toBe(false);

    mpris.updateTrack({ id: 't1', title: 'Song', artist: 'Artist', duration: 200, canSeek: true });
    expect(player.canSeek).toBe(true);

    mpris.updateTrack(null);
    expect(player.canSeek).toBe(false);
    expect(player.metadata).toEqual({});
  });

  test('updatePlaybackState("stopped") clears canSeek and blocks seeks until playback resumes', () => {
    const events = [];
    const mpris = createMprisPlayer({
      onControl: (e) => events.push(e),
      PlayerClass: FakeMprisPlayer,
      platform: 'linux',
    });
    const player = FakeMprisPlayer.lastInstance;

    mpris.updateTrack({ id: 't1', title: 'Song', artist: 'Artist', duration: 200 });
    const trackId = player.metadata['mpris:trackid'];
    expect(player.canSeek).toBe(true);

    mpris.updatePlaybackState('stopped');
    expect(player.canSeek).toBe(false);
    player.emit('position', { trackId, position: 10_000_000 });
    player.emit('seek', 5_000_000);
    expect(events).toEqual([]);

    // Resuming restores the track's seekability
    mpris.updatePlaybackState('paused');
    expect(player.canSeek).toBe(true);
    player.emit('position', { trackId, position: 10_000_000 });
    expect(events).toEqual([{ action: 'seek', position: 10 }]);
  });

  describe('getPosition() and updatePosition()', () => {
    test('overrides player.getPosition() (the method mpris-service reads for Position)', () => {
      let clock = 10_000;
      const mpris = createMprisPlayer({
        onControl: () => {},
        PlayerClass: FakeMprisPlayer,
        platform: 'linux',
        now: () => clock,
      });
      const player = FakeMprisPlayer.lastInstance;

      // Stopped / no track → 0
      expect(player.getPosition()).toBe(0);

      // Track loaded and playing from 0
      mpris.updateTrack({ id: 't1', title: 'Song', artist: 'Artist', duration: 180 });
      mpris.updatePosition(0);
      mpris.updatePlaybackState('playing');
      expect(player.getPosition()).toBe(0);
      expect(player.seekedCalls).toEqual([0]);

      // 12.5 seconds later while Playing → interpolates live position
      clock += 12_500;
      expect(player.getPosition()).toBe(12_500_000);

      // Pausing freezes position at 12.5s even without an explicit updatePosition
      mpris.updatePlaybackState('paused');
      clock += 60_000;
      expect(player.getPosition()).toBe(12_500_000);

      // Seeking while paused updates anchor and emits Seeked
      mpris.updatePosition(45.25);
      expect(player.getPosition()).toBe(45_250_000);
      expect(player.seekedCalls).toEqual([0, 45_250_000]);

      // Resuming continues from 45.25s
      mpris.updatePlaybackState('playing');
      clock += 5_000;
      expect(player.getPosition()).toBe(50_250_000);

      // Clamps at track length when elapsed exceeds duration
      clock += 200_000;
      expect(player.getPosition()).toBe(180_000_000);

      // Stopping resets position to 0
      mpris.updatePlaybackState('stopped');
      expect(player.getPosition()).toBe(0);
    });

    test('supports anchor-only updates ({ emitSeeked: false }) without emitting Seeked', () => {
      let clock = 1_000;
      const mpris = createMprisPlayer({
        onControl: () => {},
        PlayerClass: FakeMprisPlayer,
        platform: 'linux',
        now: () => clock,
      });
      const player = FakeMprisPlayer.lastInstance;

      mpris.updateTrack({ id: 't1', title: 'Song', artist: 'Artist', duration: 180 });
      mpris.updatePosition(25, { emitSeeked: false });
      mpris.updatePlaybackState('playing');
      expect(player.getPosition()).toBe(25_000_000);
      expect(player.seekedCalls).toEqual([]);

      clock += 3_000;
      expect(player.getPosition()).toBe(28_000_000);

      // Explicit seek emits Seeked
      mpris.updatePosition(90, { emitSeeked: true });
      expect(player.getPosition()).toBe(90_000_000);
      expect(player.seekedCalls).toEqual([90_000_000]);

      // Null options defaults to emitting Seeked (backwards-compatible)
      mpris.updatePosition(95, null);
      expect(player.seekedCalls).toEqual([90_000_000, 95_000_000]);
    });

    test('preserves position anchor on same-track metadata churn, resets on new track', () => {
      let clock = 5_000;
      const mpris = createMprisPlayer({
        onControl: () => {},
        PlayerClass: FakeMprisPlayer,
        platform: 'linux',
        now: () => clock,
      });
      const player = FakeMprisPlayer.lastInstance;

      mpris.updateTrack({ id: 't1', title: 'Song', artist: 'Artist', duration: 0 });
      mpris.updatePosition(0, { emitSeeked: false });
      mpris.updatePlaybackState('playing');
      clock += 20_000;
      expect(player.getPosition()).toBe(20_000_000);

      // Same track id with late art + duration repair: must NOT rewind to 0
      mpris.updateTrack({ id: 't1', title: 'Song', artist: 'Artist', duration: 210, albumArt: 'https://example.com/art.jpg' });
      expect(player.getPosition()).toBe(20_000_000);
      clock += 5_000;
      expect(player.getPosition()).toBe(25_000_000);

      // Different track id resets anchor to 0
      mpris.updateTrack({ id: 't2', title: 'Next', artist: 'Artist', duration: 150 });
      expect(player.getPosition()).toBe(0);
      clock += 3_000;
      expect(player.getPosition()).toBe(3_000_000);
    });

    test('keeps pre-pushed position when transitioning from Stopped to Paused or Playing', () => {
      let clock = 1_000;
      const mpris = createMprisPlayer({
        onControl: () => {},
        PlayerClass: FakeMprisPlayer,
        platform: 'linux',
        now: () => clock,
      });
      const player = FakeMprisPlayer.lastInstance;

      // Restored queue flow: updateTrack → updatePosition(45, { emitSeeked: false }) → updatePlaybackState('paused')
      mpris.updateTrack({ id: 'restored-1', title: 'Restored', artist: 'Artist', duration: 240 });
      mpris.updatePosition(45, { emitSeeked: false });
      mpris.updatePlaybackState('paused');
      expect(player.getPosition()).toBe(45_000_000);
      expect(player.seekedCalls).toEqual([]);

      // Transition to playing starts ticking from 45s
      mpris.updatePlaybackState('playing');
      clock += 4_000;
      expect(player.getPosition()).toBe(49_000_000);
    });

    test('ignores updatePosition with no track loaded, ignores non-finite values, and clamps oversize values', () => {
      const mpris = createMprisPlayer({ onControl: () => {}, PlayerClass: FakeMprisPlayer, platform: 'linux' });
      const player = FakeMprisPlayer.lastInstance;

      // No track loaded → ignored (no spurious Seeked signal)
      mpris.updatePosition(15);
      expect(player.seekedCalls).toEqual([]);
      expect(player.getPosition()).toBe(0);

      mpris.updateTrack({ id: 't1', title: 'Song', artist: 'Artist', duration: 100 });
      mpris.updatePlaybackState('paused');
      mpris.updatePosition(30);
      expect(player.getPosition()).toBe(30_000_000);

      mpris.updatePosition(NaN);
      mpris.updatePosition(Infinity);
      mpris.updatePosition(undefined);
      expect(player.getPosition()).toBe(30_000_000);
      expect(player.seekedCalls).toEqual([30_000_000]);

      mpris.updatePosition(150);
      expect(player.getPosition()).toBe(100_000_000);
      expect(player.seekedCalls).toEqual([30_000_000, 100_000_000]);
    });
  });

  describe('inbound SetPosition (position) and Seek (seek) events', () => {
    test('SetPosition forwards valid seek in seconds and drops invalid/stale calls per MPRIS 2.2 spec', () => {
      const events = [];
      const mpris = createMprisPlayer({
        onControl: (e) => events.push(e),
        PlayerClass: FakeMprisPlayer,
        platform: 'linux',
      });
      const player = FakeMprisPlayer.lastInstance;

      // No track loaded → ignored
      player.emit('position', { trackId: '/com/parachord/track/t1', position: 10_000_000 });
      expect(events).toEqual([]);

      mpris.updateTrack({ id: 't1', title: 'Song', artist: 'Artist', duration: 120 });
      const trackId = player.metadata['mpris:trackid'];

      // Wrong trackId → ignored
      player.emit('position', { trackId: '/com/parachord/track/other', position: 30_000_000 });
      // Negative position → ignored
      player.emit('position', { trackId, position: -1 });
      // Beyond track length → ignored
      player.emit('position', { trackId, position: 120_000_001 });
      // Non-finite → ignored
      player.emit('position', { trackId, position: NaN });
      expect(events).toEqual([]);

      // Valid boundaries: 0, mid-track, exact end
      player.emit('position', { trackId, position: 0 });
      player.emit('position', { trackId, position: 42_500_000 });
      player.emit('position', { trackId, position: 120_000_000 });
      expect(events).toEqual([
        { action: 'seek', position: 0 },
        { action: 'seek', position: 42.5 },
        { action: 'seek', position: 120 },
      ]);

      // canSeek = false (browser/external playback) → ignored
      mpris.updateTrack({ id: 't1', title: 'Song', artist: 'Artist', duration: 120, canSeek: false });
      player.emit('position', { trackId, position: 10_000_000 });
      expect(events).toHaveLength(3);
    });

    test('SetPosition allows non-negative seeks when track duration is unknown (0)', () => {
      const events = [];
      const mpris = createMprisPlayer({
        onControl: (e) => events.push(e),
        PlayerClass: FakeMprisPlayer,
        platform: 'linux',
      });
      const player = FakeMprisPlayer.lastInstance;

      mpris.updateTrack({ id: 't1', title: 'Stream', artist: 'Artist', duration: 0 });
      const trackId = player.metadata['mpris:trackid'];

      player.emit('position', { trackId, position: 65_000_000 });
      expect(events).toEqual([{ action: 'seek', position: 65 }]);
    });

    test('Seek forwards signed relative delta in seconds when seekable', () => {
      const events = [];
      const mpris = createMprisPlayer({
        onControl: (e) => events.push(e),
        PlayerClass: FakeMprisPlayer,
        platform: 'linux',
      });
      const player = FakeMprisPlayer.lastInstance;

      // No track → ignored
      player.emit('seek', 5_000_000);
      expect(events).toEqual([]);

      mpris.updateTrack({ id: 't1', title: 'Song', artist: 'Artist', duration: 120 });

      player.emit('seek', 10_000_000);
      player.emit('seek', -5_500_000);
      player.emit('seek', NaN);
      expect(events).toEqual([
        { action: 'seek-relative', delta: 10 },
        { action: 'seek-relative', delta: -5.5 },
      ]);

      // canSeek = false → ignored
      mpris.updateTrack({ id: 't1', title: 'Song', artist: 'Artist', duration: 120, canSeek: false });
      player.emit('seek', 10_000_000);
      expect(events).toHaveLength(2);
    });
  });

  describe('@jellybrick/mpris-service runtime contract', () => {
    test('pins Position -> getPosition(), CanSeek, SetPosition/Seek events & BigInt µs units, and Seeked', async () => {
      const exportedInterfaces = [];
      let realPlayerInstance = null;

      await jest.isolateModulesAsync(async () => {
        const realDbus = jest.requireActual('@jellybrick/dbus-next');
        const fakeBus = new EventEmitter();
        fakeBus.export = (objPath, iface) => {
          exportedInterfaces.push({ objPath, iface });
        };
        fakeBus.requestName = jest.fn().mockResolvedValue(realDbus.RequestNameReply.PRIMARY_OWNER);

        jest.doMock('@jellybrick/dbus-next', () => ({
          ...realDbus,
          sessionBus: () => fakeBus,
        }));

        const RealMprisPlayer = require('@jellybrick/mpris-service');
        expect(typeof RealMprisPlayer.prototype.getPosition).toBe('function');
        expect(Object.getOwnPropertyDescriptor(RealMprisPlayer.prototype, 'position')).toBeUndefined();

        class InstrumentedRealPlayer extends RealMprisPlayer {
          constructor(opts) {
            super(opts);
            realPlayerInstance = this;
          }
        }

        const events = [];
        let clock = 100_000;
        const isolatedCreate = require('../../mpris-player');
        const mpris = isolatedCreate({
          onControl: (e) => events.push(e),
          PlayerClass: InstrumentedRealPlayer,
          platform: 'linux',
          now: () => clock,
        });

        // Allow async init() to finish registering PlayerInterface
        await Promise.resolve();
        await Promise.resolve();

        const playerIface = realPlayerInstance.interfaces.player;
        expect(playerIface).toBeDefined();
        expect(exportedInterfaces.some((x) => x.iface === playerIface)).toBe(true);
        expect(playerIface.CanSeek).toBe(false);
        expect(playerIface.Position).toBe(0);

        const seekedSpy = jest.spyOn(playerIface, 'Seeked');

        // Load a track + anchor without Seeked + start playing
        mpris.updateTrack({ id: 'real-1', title: 'Track', artist: 'Artist', duration: 200 });
        expect(playerIface.CanSeek).toBe(true);

        mpris.updatePosition(10, { emitSeeked: false });
        mpris.updatePlaybackState('playing');
        expect(seekedSpy).not.toHaveBeenCalled();
        expect(playerIface.Position).toBe(10_000_000);

        // Live interpolation through real PlayerInterface.Position getter
        clock += 7_500;
        expect(playerIface.Position).toBe(17_500_000);

        // Explicit updatePosition invokes real PlayerInterface.Seeked with integer µs
        mpris.updatePosition(50.25);
        expect(seekedSpy).toHaveBeenCalledTimes(1);
        expect(seekedSpy).toHaveBeenCalledWith(50_250_000);
        expect(playerIface.Position).toBe(50_250_000);

        // Real PlayerInterface.SetPosition receives BigInt µs from D-Bus and emits 'position'
        const trackId = realPlayerInstance.metadata['mpris:trackid'];
        playerIface.SetPosition(trackId, 42_500_000n);
        // Real PlayerInterface.Seek receives signed BigInt µs from D-Bus and emits 'seek'
        playerIface.Seek(-5_500_000n);

        expect(events).toEqual([
          { action: 'seek', position: 42.5 },
          { action: 'seek-relative', delta: -5.5 },
        ]);

        // Disabling CanSeek blocks D-Bus SetPosition and Seek
        mpris.updateTrack({ id: 'real-1', title: 'Track', artist: 'Artist', duration: 200, canSeek: false });
        expect(playerIface.CanSeek).toBe(false);
        playerIface.SetPosition(trackId, 10_000_000n);
        playerIface.Seek(5_000_000n);
        expect(events).toHaveLength(2);
      });
    });
  });
});
