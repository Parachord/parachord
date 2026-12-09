/**
 * One queue_add per model turn, and the conversation records the calls that
 * actually ran (src/renderer/lib/merge-queue-add-calls.js). AIChatService ran
 * the merged list but recorded the original one, so a turn with two
 * queue_add calls left a call with no answer in the history, and every
 * provider refuses that on the next message.
 */

const fs = require('fs');
const path = require('path');
const { mergeQueueAddCalls } = require('../../src/renderer/lib/merge-queue-add-calls');

const add = (id, ...titles) => ({
  id,
  name: 'queue_add',
  arguments: { tracks: titles.map((title) => ({ artist: 'A', title })) },
});

describe('mergeQueueAddCalls', () => {
  test('a turn with one or no queue_add is returned as is', () => {
    const calls = [{ id: 'p', name: 'play', arguments: {} }, add('q', 'x')];
    expect(mergeQueueAddCalls(calls)).toBe(calls);
    expect(mergeQueueAddCalls([])).toEqual([]);
    expect(mergeQueueAddCalls(undefined)).toEqual([]);
  });

  test('several become one, with every track, in the first one\'s place and id', () => {
    const calls = [add('q1', 'a'), { id: 's', name: 'shuffle', arguments: { enabled: true } }, add('q2', 'b', 'c')];
    const out = mergeQueueAddCalls(calls);
    expect(out.map((c) => c.id)).toEqual(['q1', 's']);
    expect(out[0].arguments.tracks.map((t) => t.title)).toEqual(['a', 'b', 'c']);
  });

  test('keeps the first call\'s other fields (Gemini\'s thoughtSignature)', () => {
    const first = { ...add('q1', 'a'), thoughtSignature: 'sig' };
    const out = mergeQueueAddCalls([first, add('q2', 'b')]);
    expect(out[0].thoughtSignature).toBe('sig');
  });

  test('does not change the calls passed in', () => {
    const first = add('q1', 'a');
    mergeQueueAddCalls([first, add('q2', 'b')]);
    expect(first.arguments.tracks).toHaveLength(1);
  });
});

describe('AIChatService records the calls it ran', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/renderer/app.js'), 'utf8');
  const start = src.indexOf('async handleToolCalls(');
  const body = src.slice(start, src.indexOf('buildSystemPrompt(context)', start));

  test('the recorded assistant turn holds the merged calls, and those are the ones run', () => {
    expect(body).toMatch(/const deduplicatedCalls = mergeQueueAddCalls\(calls\)/);
    expect(body).toMatch(/tool_calls: deduplicatedCalls/);
    expect(body).toMatch(/for \(const call of deduplicatedCalls\)/);
    expect(body).not.toMatch(/tool_calls: calls\b/);
  });
});
