/**
 * The request a multi-turn, tool-using Shuffleupagus conversation sends.
 *
 * AIChatService keeps one history for every provider: an assistant turn that
 * called tools carries `tool_calls`, and each call's answer follows as a
 * `role: 'tool'` message (with `name` and `tool_call_id`). Each AI plug-in
 * turns that into its API's shape, and a conversation that has used a tool
 * once sends that shape on every later message.
 *
 * Gemini (2.3.5) sent tool answers with role `function`, which Gemini's API
 * now refuses ("Role 'function' is not supported. Please use a valid role:
 * user, model."), and dropped the model's own functionCall parts, so a
 * functionResponse arrived with no call before it. Once a conversation had
 * created a playlist, every message in it failed (2026-12-09, 0.9.15).
 */

const gemini = require('../../plugins-src/gemini/implementation');
const claude = require('../../plugins-src/claude/implementation');
const claudeManifest = require('../../plugins-src/claude/manifest.json');

const TOOLS = [
  { name: 'create_playlist', description: 'Create a playlist', parameters: { type: 'object', properties: {} } },
  { name: 'queue_add', description: 'Add to queue', parameters: { type: 'object', properties: {} } },
];

// A conversation that created a playlist, answered, and then got a new
// question: what AIChatService sends on the second user message.
const AFTER_ONE_TOOL = [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'Make me a playlist' },
  {
    role: 'assistant',
    content: '',
    tool_calls: [{ id: 'call_1', name: 'create_playlist', arguments: { name: 'Rainy' } }],
  },
  { role: 'tool', name: 'create_playlist', tool_call_id: 'call_1', content: '{"success":true,"id":"p1"}' },
  { role: 'assistant', content: 'Made it.' },
  { role: 'user', content: 'Now play something' },
];

// One assistant turn that called two tools at once.
const TWO_CALLS = [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'Play and save' },
  {
    role: 'assistant',
    content: 'On it.',
    tool_calls: [
      { id: 'call_a', name: 'create_playlist', arguments: { name: 'A' } },
      { id: 'call_b', name: 'queue_add', arguments: { tracks: [] } },
    ],
  },
  { role: 'tool', name: 'create_playlist', tool_call_id: 'call_a', content: '{"success":true}' },
  { role: 'tool', name: 'queue_add', tool_call_id: 'call_b', content: '{"success":true}' },
];

let lastBody;
let lastUrl;
let reply;
beforeEach(() => {
  lastBody = null;
  lastUrl = null;
  reply = null;
  global.fetch = jest.fn(async (url, init) => {
    lastUrl = String(url);
    lastBody = init && init.body ? JSON.parse(init.body) : null;
    const google = { candidates: [{ content: { parts: [{ text: 'ok' }] } }] };
    const anthropic = { content: [{ type: 'text', text: 'ok' }] };
    const body = reply || (lastUrl.includes('anthropic') ? anthropic : google);
    return { ok: true, json: async () => body };
  });
});
afterEach(() => { delete global.fetch; });

describe('Gemini: a conversation that has used a tool', () => {
  test('uses only the roles Gemini accepts, user and model', async () => {
    await gemini.chat(AFTER_ONE_TOOL, TOOLS, { apiKey: 'k' });
    const roles = lastBody.contents.map((c) => c.role);
    expect(roles.every((r) => r === 'user' || r === 'model')).toBe(true);
  });

  test('sends the model\'s call, then the answer to it as a user turn', async () => {
    await gemini.chat(AFTER_ONE_TOOL, TOOLS, { apiKey: 'k' });
    const c = lastBody.contents;
    const callTurn = c.findIndex((t) => t.parts.some((p) => p.functionCall));
    expect(callTurn).toBeGreaterThan(-1);
    expect(c[callTurn].role).toBe('model');
    expect(c[callTurn].parts.find((p) => p.functionCall).functionCall)
      .toEqual({ name: 'create_playlist', args: { name: 'Rainy' } });

    const answer = c[callTurn + 1];
    expect(answer.role).toBe('user');
    expect(answer.parts).toHaveLength(1);
    expect(answer.parts[0].functionResponse.name).toBe('create_playlist');
    expect(answer.parts[0].functionResponse.response).toBeDefined();
  });

  test('never sends an empty text part', async () => {
    await gemini.chat(AFTER_ONE_TOOL, TOOLS, { apiKey: 'k' });
    for (const turn of lastBody.contents) {
      expect(turn.parts.length).toBeGreaterThan(0);
      for (const part of turn.parts) {
        if ('text' in part) expect(part.text).not.toBe('');
      }
    }
  });

  test('answers to two calls in one turn go back together, one part each', async () => {
    await gemini.chat(TWO_CALLS, TOOLS, { apiKey: 'k' });
    const c = lastBody.contents;
    const callTurn = c.find((t) => t.role === 'model');
    expect(callTurn.parts.filter((p) => p.functionCall)).toHaveLength(2);
    expect(callTurn.parts[0]).toEqual({ text: 'On it.' });
    const answers = c[c.indexOf(callTurn) + 1];
    expect(answers.role).toBe('user');
    expect(answers.parts.map((p) => p.functionResponse.name)).toEqual(['create_playlist', 'queue_add']);
    expect(c).toHaveLength(3);
  });

  // Gemini 3 and the 2.5 thinking models put a thoughtSignature on a
  // functionCall part, and Gemini 3 refuses a history that leaves it off.
  test('keeps a call\'s thoughtSignature and sends it back with the call', async () => {
    reply = {
      candidates: [{
        content: {
          parts: [{ functionCall: { name: 'create_playlist', args: { name: 'X' } }, thoughtSignature: 'sig-1' }],
        },
      }],
    };
    const out = await gemini.chat(AFTER_ONE_TOOL.slice(0, 2), TOOLS, { apiKey: 'k' });
    expect(out.toolCalls[0].thoughtSignature).toBe('sig-1');

    reply = null;
    const history = [
      ...AFTER_ONE_TOOL.slice(0, 2),
      { role: 'assistant', content: '', tool_calls: out.toolCalls },
      { role: 'tool', name: 'create_playlist', tool_call_id: out.toolCalls[0].id, content: '{}' },
    ];
    await gemini.chat(history, TOOLS, { apiKey: 'k' });
    const callPart = lastBody.contents[1].parts.find((p) => p.functionCall);
    expect(callPart.thoughtSignature).toBe('sig-1');
  });
});

describe('Claude: a conversation that has used a tool', () => {
  test('answers to two calls in one turn go back in one user message', async () => {
    await claude.chat(TWO_CALLS, TOOLS, { apiKey: 'k', model: 'claude-sonnet-5-5' });
    const m = lastBody.messages;
    expect(m.map((x) => x.role)).toEqual(['user', 'assistant', 'user']);
    expect(m[2].content.map((b) => b.tool_use_id)).toEqual(['call_a', 'call_b']);
  });
});

// Every model the Claude plug-in offered (Sonnet 4, Sonnet 3.5, Haiku 3.5)
// has been retired by Anthropic, so the API answered "model not found" and
// the settings dialog had nothing current to pick.
const RETIRED = ['claude-sonnet-4-20250514', 'claude-3-5-sonnet-20241022', 'claude-3-5-haiku-20241022'];

describe('Claude models', () => {
  const model = claudeManifest.settings.configurable.model;

  test('the model list comes from Anthropic, with current models as the fallback', () => {
    expect(model.type).toBe('dynamic-select');
    const offered = model.fallbackOptions.map((o) => o.value);
    expect(offered).toContain(model.default);
    for (const id of RETIRED) expect(offered).not.toContain(id);
    expect(RETIRED).not.toContain(model.default);
  });

  test('listModels reads GET /v1/models with the key in a header', async () => {
    reply = {
      data: [
        { type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' },
        { type: 'model', id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' },
      ],
      has_more: false,
    };
    const out = await claude.listModels({ apiKey: 'sk-ant-k' });
    expect(lastUrl).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/models/);
    expect(lastUrl).not.toContain('sk-ant-k');
    const init = global.fetch.mock.calls[0][1];
    expect(init.headers['x-api-key']).toBe('sk-ant-k');
    expect(init.headers['anthropic-version']).toBeDefined();
    expect(out).toEqual([
      { value: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
      { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
    ]);
  });

  test('listModels without a key asks nothing', async () => {
    expect(await claude.listModels({})).toEqual([]);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test.each(RETIRED)('a saved retired model (%s) is sent as the current default', async (id) => {
    await claude.chat(AFTER_ONE_TOOL, TOOLS, { apiKey: 'k', model: id });
    expect(lastBody.model).toBe(model.default);
  });

  test('a current saved model is sent as is', async () => {
    await claude.chat(AFTER_ONE_TOOL, TOOLS, { apiKey: 'k', model: 'claude-haiku-5-5' });
    expect(lastBody.model).toBe('claude-haiku-5-5');
  });

  // Current models think before they answer, and thinking counts against
  // max_tokens; 1024 cut replies off.
  test('leaves room for thinking and a full answer', async () => {
    await claude.chat(AFTER_ONE_TOOL, TOOLS, { apiKey: 'k' });
    expect(lastBody.max_tokens).toBeGreaterThanOrEqual(8192);
  });
});
