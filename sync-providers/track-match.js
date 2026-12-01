// sync-providers/track-match.js — which search result, if any, is the track
// that was asked for?
//
// A search result carries its own names, so handlePlay's confidence check can
// only ever compare it with itself. This choice is the last place a wrong song
// can be refused, and returning the first result when nothing matched played
// "Untitled #4" for a link to "Happy Me" (#1241). Returning null is the point:
// callers report "not found".
//
// Lives here rather than in src/ because tools/dj-tools.js needs it and the main
// process loads that file, while package.json leaves src/ out of the packaged app.

const { normalizeStr, validateResolvedTrack, sameArtistCredit } = require('./confidence-scoring');
const { isOtherVersion } = require('./track-variants');
const { normalizeAlbumTitle } = require('./album-title');

// A trailing remaster label on a title: "- 2016 Remaster", "- Remastered 2009",
// "- 2003 Digital Remaster", "(Remastered)", "[2011 Remaster]", "- Remastered
// Version". It labels an edition of the same studio recording. Only at the end,
// after a dash or in brackets, so "Remaster Me" keeps its name. Same pattern as
// mobile's REMASTER_LABEL (parachord-mobile#581); keep the two the same.
const REMASTER_WORDS = '(?:\\d{4} )?(?:digital(?:ly)? )?remaster(?:ed)?(?: \\d{4})?(?: version| edition)?';
const REMASTER_LABEL = new RegExp(` *(?:- *${REMASTER_WORDS}|[(\\[] *${REMASTER_WORDS} *[)\\]]) *$`);

// Lowercased and NFKD-folded (so a full-width bracket is a plain one), the way
// normalizeStr folds before it drops punctuation.
function foldForLabel(title) {
  return String(title || '').toLowerCase().normalize('NFKD');
}

function hasRemasterLabel(title) {
  return REMASTER_LABEL.test(foldForLabel(title));
}

function withoutRemasterLabel(title) {
  return foldForLabel(title).replace(REMASTER_LABEL, '');
}

// The exact tier's artist half: the same normalized name, or the same credit
// however it is joined.
function sameCreditAs(resultArtist, targetArtist, normTargetArtist) {
  return normalizeStr(resultArtist) === normTargetArtist || sameArtistCredit(resultArtist, targetArtist);
}

// How well a hit's album matches the one asked for, folded the way the album
// page folds one (edition suffixes aside): 0 the same album, 1 unknown (a side
// names none, so it neither wins nor loses), 2 a different album. Unknown sits
// between the two on purpose: a plug-in that leaves `album` off a live cut must
// not beat a hit that names the right album, and it must still be playable
// after the hits that agree, because a library tags an album its own way.
function albumRank(result, targetAlbum) {
  if (!targetAlbum) return 1;
  const found = normalizeAlbumTitle((result && result.album) || '');
  if (!found) return 1;
  if (found === targetAlbum) return 0;
  // A near-equal album ranks with the equal one: a library tags "Great Cold
  // Distance" where the request says "The Great Cold Distance", and without
  // this the correctly tagged copy would rank below an UNTAGGED copy of the
  // same recording, which is the one case a bare "no album" should not win.
  const withoutArticle = (title) => title.replace(/^the/, '');
  return withoutArticle(found) === withoutArticle(targetAlbum) ? 0 : 2;
}

function pickTrackMatch(results, targetArtist, targetTitle, { mbid, isrc, album } = {}) {
  if (!results || results.length === 0) return null;
  // Tier 1: exact MusicBrainz recording MBID — a definitive identity match
  // that's immune to artist/title formatting differences. Case-insensitive on
  // both sides, as calculateConfidence compares the same ids: a service that
  // upper-cases its tag (or a caller that does) is still the same recording.
  if (mbid) {
    const wantedMbid = String(mbid).trim().toLowerCase();
    const m = results.find(r => {
      const found = String(r.mbid || r.recordingMbid || '').trim().toLowerCase();
      return !!found && found === wantedMbid;
    });
    if (m) return m;
  }
  // Tier 2: exact ISRC — also a definitive recording-identity match.
  if (isrc) {
    const ti = String(isrc).trim().toUpperCase();
    const m = results.find(r => r.isrc && String(r.isrc).trim().toUpperCase() === ti);
    if (m) return m;
  }
  const normTargetArtist = normalizeStr(targetArtist);
  const normTargetTitle = normalizeStr(targetTitle);
  // Tier 3: exact normalized name (artist + title). A trailing remaster label
  // on the result doesn't count against it unless the request names one too:
  // Spotify labels remastered studio tracks while a live album or an outtakes
  // set carries the bare title, so a raw comparison picked Ramones' live
  // "Judy Is a Punk" over "Judy Is a Punk - 2016 Remaster" ranked above it
  // (#1304).
  const targetLabelled = hasRemasterLabel(targetTitle);
  // The album is part of this tier, but only as a tie-break: two recordings of
  // one song can share an artist and a title exactly (a studio cut and the live
  // album's copy of it, both tagged without a "(Live)"), so the name alone
  // cannot tell them apart and the plug-in's order decided which one played
  // (Katatonia's "Leaders" played live from Live Consternation while the studio
  // album sat on the same server). A hit whose album matches is preferred, then
  // one that names no album at all, then one naming another album — never a
  // rejection, since a library tags an album its own way ("Great Cold Distance"
  // for a request of "The Great Cold Distance") and the track still has to
  // resolve.
  const targetAlbum = album ? normalizeAlbumTitle(album) : '';
  // The artist half is the same *credit*, however the joiner spells it: a request
  // for "Erykah Badu and The Alchemist" is the joint row, not the solo "Erykah
  // Badu" row that containment would accept and that ranked above it
  // (parachord#1258 step 1 review). A shared name is not the same credit.
  let best = null;
  let bestRank = 3;
  for (const r of results) {
    const title = targetLabelled ? r.title : withoutRemasterLabel(r.title);
    if (!sameCreditAs(r.artist, targetArtist, normTargetArtist)) continue;
    if (normalizeStr(title) !== normTargetTitle) continue;
    const rank = albumRank(r, targetAlbum);
    if (rank < bestRank) {
      best = r;
      bestRank = rank;
      if (rank === 0) break;
    }
  }
  if (best) return best;
  // Tier 4: a contains match that is not another version (a cover, remix or
  // live cut the target title doesn't name). Tier 5: any contains match, so
  // "Song - Remastered"-style catalog titles and variant-only results still
  // resolve. The album breaks a tie in both, in the same order as tier 3 —
  // agreeing first, then a hit that names no album, then one that names another
  // — and still never a rejection.
  for (const wantRank of [0, 1, 2]) {
    for (const r of results) {
      if (albumRank(r, targetAlbum) === wantRank &&
          !isOtherVersion(r, targetArtist, targetTitle) &&
          validateResolvedTrack(r, targetArtist, targetTitle)) {
        return r;
      }
    }
  }
  for (const wantRank of [0, 1, 2]) {
    for (const r of results) {
      if (albumRank(r, targetAlbum) === wantRank && validateResolvedTrack(r, targetArtist, targetTitle)) {
        return r;
      }
    }
  }
  return null;
}

module.exports = { pickTrackMatch };
