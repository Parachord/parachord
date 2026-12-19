// src/renderer/lib/same-recording.js: are two tracks the same recording, when
// their albums differ? Used to treat the album and single versions of a saved
// song as one saved song (#1240), but only when they are one: a radio edit,
// a live cut or an early EP's shorter take shares the name and is another
// recording.
//
// The rule, for two tracks with the same artist and title ("(Single Version)"
// and "(Album Version)" aside):
//   1. both have an ISRC we can trust: they're the same when one is shared;
//   2. otherwise both have a length: the same within LENGTH_TOLERANCE_S;
//   3. otherwise there's no evidence, and they're not.
//
// "Trust" matters. Nearly every ISRC on a collection row comes from its Apple
// Music source, and when Apple Music lacks the exact version the source is the
// nearest one: a 215s EP version carrying the 407s album cut's source, and its
// ISRC. So a source lends its ISRC only when its length fits the track's.
//
// Pure, no React, loads under plain Node.

'use strict';

const { normalizeStr } = require('../../../sync-providers/confidence-scoring');
const { pickTrackIsrc } = require('./track-isrc');

// Services round the same recording a second or two apart.
const LENGTH_TOLERANCE_S = 3;

// A title that only says which release it's from. Live, remix, edit and
// remaster name another recording, so they stay in the title.
const VERSION_LABEL = /\s*(?:[([]\s*(?:single|album)\s+version\s*[)\]]|\s[-–—]\s*(?:single|album)\s+version)\s*$/i;

const positive = (n) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null);

// Seconds, or null. `duration` is seconds everywhere; `length` (a MusicBrainz
// track) is milliseconds.
const lengthOf = (track) => positive(track.duration) || (positive(track.length) ? track.length / 1000 : null);

const lengthsFit = (a, b) => !!a && !!b && Math.abs(a - b) <= LENGTH_TOLERANCE_S;

// artist + title to compare by. This runs over the whole collection under
// every render of a heart, so each track object's key is kept, and rebuilt if
// its names change.
const nameKeys = new WeakMap();
const nameKeyOf = (track) => {
  const { artist, title } = track;
  const kept = nameKeys.get(track);
  if (kept && kept.artist === artist && kept.title === title) return kept.key;
  const a = typeof artist === 'string' ? normalizeStr(artist) : '';
  const t = typeof title === 'string' ? (normalizeStr(title.replace(VERSION_LABEL, '')) || normalizeStr(title)) : '';
  const key = a && t ? `${a}\u0000${t}` : null;
  nameKeys.set(track, { artist, title, key });
  return key;
};

// The ISRCs that are this recording's: the track's own, and those of sources
// whose length fits the track's.
function trustedIsrcs(track) {
  const codes = new Set();
  const add = (isrc) => { const code = pickTrackIsrc({ isrc }); if (code) codes.add(code); };
  add(track.isrc);
  const length = lengthOf(track);
  for (const source of Object.values(track.sources || {})) {
    if (source && !source.noMatch && lengthsFit(length, lengthOf(source))) add(source.isrc);
  }
  return codes;
}

function sameRecording(a, b) {
  if (!a || !b) return false;
  const key = nameKeyOf(a);
  if (!key || key !== nameKeyOf(b)) return false;
  const codesA = trustedIsrcs(a);
  const codesB = trustedIsrcs(b);
  if (codesA.size && codesB.size) return [...codesA].some((code) => codesB.has(code));
  return lengthsFit(lengthOf(a), lengthOf(b));
}

module.exports = { sameRecording, trustedIsrcs, LENGTH_TOLERANCE_S };
