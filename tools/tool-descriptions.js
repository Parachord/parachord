// Tool descriptions shared by the chat's tool list (src/renderer/app.js) and
// the MCP registry (tools/dj-tools.js), so a model reads the same words
// whichever way it reaches the tools.
//
// `search` only looks up names. Described as "Search for tracks … Returns a
// list of matching tracks", it read as a way to find music, and a model asked
// for "something like X" searched for X and offered the results: X, its
// remixes and its artist's best-known songs (#1780). The words now say what it
// can't do and point at queue_add, which finds each track itself.

const SEARCH_TOOL_DESCRIPTION =
  'Look up tracks by name: an artist, a title, or both. It only finds what you name, never similar music. ' +
  'To play music like a song, choose the tracks yourself and pass them to queue_add, which finds each one without a search.';

const QUEUE_ADD_FINDS_TRACKS =
  'Give each track\'s artist and title: the app finds where to play it, so there is no need to search first.';

module.exports = { SEARCH_TOOL_DESCRIPTION, QUEUE_ADD_FINDS_TRACKS };
