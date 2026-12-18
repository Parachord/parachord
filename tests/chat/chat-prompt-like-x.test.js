/**
 * "Something like X" (parachord#1780).
 *
 * Asked for something like a Nine Inch Nails song, Shuffleupagus on two
 * models answered with the seed song, a remix of it and two more NIN songs.
 * Those were exactly what `search` returns for the song's name: the model
 * searched for X and offered the results, because the tool read as a way to
 * find music and nothing said a "like X" request is a mix it picks itself.
 *
 * Whether a model follows the words can only be checked in a real chat. This
 * pins that the words are there: the MUSIC LIKE X rule right after the
 * track-count rule, and the same `search` and `queue_add` wording in the
 * chat's tool list and the MCP registry.
 */
const fs = require('fs');
const path = require('path');
const { SEARCH_TOOL_DESCRIPTION, QUEUE_ADD_FINDS_TRACKS } = require('../../tools/tool-descriptions');
const { djTools } = require('../../tools/dj-tools');

const source = fs.readFileSync(path.join(__dirname, '../../src/renderer/app.js'), 'utf8');
const start = source.indexOf('const AI_CHAT_SYSTEM_PROMPT = `');
const prompt = source.slice(start, source.indexOf('`;', start));
const lines = prompt.split('\n');

describe('chat system prompt: music like X', () => {
  const i = lines.findIndex((line) => line.startsWith('- MUSIC LIKE X:'));
  const rule = lines[i] || '';

  test('comes right after the track-count rule', () => {
    expect(i).toBeGreaterThan(-1);
    expect(lines[i - 1]).toMatch(/^- HOW MANY TRACKS:/);
  });

  test('makes "like X" a 10-track mix the model picks itself', () => {
    expect(rule).toContain('"Something like X"');
    expect(rule).toContain('is a mix, so it gets 10 tracks');
    expect(rule).toContain('Choose the tracks yourself');
    expect(rule).toContain('Do NOT search for X');
  });

  test('asks for varied artists and one version of a song', () => {
    expect(rule).toContain('at most one track by X\'s artist');
    expect(rule).toContain('never two versions of one song');
  });

  test('queues them in one call', () => {
    expect(rule).toContain('ONE queue_add call');
    expect(prompt).toContain('"Give me something like X" / any multi-track request →');
  });

  test('the actions list no longer calls search a way to find music', () => {
    expect(prompt).not.toContain('- search: Find tracks (returns results you can then play/queue)');
    expect(prompt).toContain('- search: Look up a track or artist by name. It never finds similar music (see MUSIC LIKE X)');
  });
});

describe('search and queue_add wording is shared', () => {
  test('search says it never finds similar music', () => {
    expect(SEARCH_TOOL_DESCRIPTION).toContain('never similar music');
    expect(SEARCH_TOOL_DESCRIPTION).toContain('queue_add');
  });

  test('the MCP registry uses it', () => {
    const tools = djTools;
    expect(tools.find((t) => t.name === 'search').description).toBe(SEARCH_TOOL_DESCRIPTION);
    expect(tools.find((t) => t.name === 'queue_add').description).toContain(QUEUE_ADD_FINDS_TRACKS);
  });

  test('the chat tool list uses it, and no copy of the old words is left', () => {
    expect(source).toContain('description: SEARCH_TOOL_DESCRIPTION,');
    expect(source).toContain('${QUEUE_ADD_FINDS_TRACKS}');
    expect(source).not.toContain('Search for tracks across all music sources. Returns a list of matching tracks.');
  });
});
