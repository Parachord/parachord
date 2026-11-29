// src/renderer/lib/plural.js: "1 track", "2 tracks", "1,204 tracks". Every
// count in UI text goes through countOf, so a single item never reads
// "1 tracks" (#1388). Plain module; loads under plain Node.

// The number, grouped for the reader, and the word in the form it takes.
// pluralForm defaults to singular + "s".
function countOf(n, singular, pluralForm) {
  const num = Number(n) || 0;
  const word = num === 1 ? singular : (pluralForm || `${singular}s`);
  return `${num.toLocaleString('en-US')} ${word}`;
}

// Names in a sentence: "Last.fm", "Last.fm and ListenBrainz", "A, B and C".
// "A, B and C"; `word` joins the last two ("or" for "A or B").
function andList(names, word = 'and') {
  const list = (Array.isArray(names) ? names : []).filter((n) => typeof n === 'string' && n);
  if (list.length <= 1) return list[0] || '';
  return `${list.slice(0, -1).join(', ')} ${word} ${list[list.length - 1]}`;
}

module.exports = { countOf, andList };
