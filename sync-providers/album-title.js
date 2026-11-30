// sync-providers/album-title.js — one album title, folded for comparison.
//
// Moved out of src/renderer/lib/album-catalog.js (which still owns the album
// page's catalog rules and re-exports this): the track matcher needs it, and
// track-match.js lives here because tools/dj-tools.js requires it and
// package.json leaves src/ out of the packaged app — so it cannot reach into
// src/renderer/lib. Same reason confidence-scoring.js lives here.
//
// The rule, unchanged: NFKD-fold and lower-case; drop an edition or format
// suffix a service appends and the user's request usually lacks ("(Deluxe)",
// "- Remastered", "[Expanded]", "- Single"); spell "&" as "and"; drop
// punctuation and spaces. A title with no letters or digits at all ("÷", "+",
// "×") folds to nothing and is then compared as written, so it can match
// itself (the album page could not open Ed Sheeran's "÷ (Deluxe)" while main
// opened it).

const stripMarks = (s) => {
  let out = String(s || '');
  try { out = out.normalize('NFKD').replace(/\p{M}/gu, ''); } catch (_e) { /* old engines */ }
  return out.toLowerCase();
};

// Edition and format suffixes services add to an album title, which
// MusicBrainz's title and the user's request usually lack.
const EDITION = /\s*[([]\s*(?:[^)\]]*\b(?:deluxe|expanded|remaster(?:ed)?|anniversary|edition|version|explicit|clean|bonus|reissue|mono|stereo)\b[^)\]]*)[)\]]\s*/gi;
const FORMAT_SUFFIX = /\s+-\s+(?:single|ep|lp)\s*$/i;

function normalizeAlbumTitle(title) {
  const s = stripMarks(title).replace(EDITION, ' ').replace(FORMAT_SUFFIX, '');
  return s.replace(/&/g, 'and').replace(/[^\p{L}\p{N}]+/gu, '') || s.trim().replace(/\s+/g, ' ');
}

module.exports = { normalizeAlbumTitle };
