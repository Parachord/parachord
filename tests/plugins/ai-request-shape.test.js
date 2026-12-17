/**
 * The request bodies the ChatGPT and Gemini plugins send. Home's AI
 * suggestions call chat() with an empty tools list (they want a plain JSON
 * answer); ChatGPT used to send that as `tools: []` + `tool_choice: 'auto'`,
 * which OpenAI rejects with a 400, so every Refresh failed in about a second
 * and the old suggestions stayed. The ChatGPT tests also cover model-specific
 * options in chat with and without tools and in playlist generation.
 */

const chatgpt = require('../../plugins-src/chatgpt/implementation');
const gemini = require('../../plugins-src/gemini/implementation');

const TOOL = { name: 'play', description: 'Play a track', parameters: { type: 'object', properties: {} } };
const MESSAGES = [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'hi' },
];

let lastBody;
beforeEach(() => {
  lastBody = null;
  global.fetch = jest.fn(async (url, init) => {
    lastBody = JSON.parse(init.body);
    const openai = { choices: [{ message: { content: '[]' } }] };
    const google = { candidates: [{ content: { parts: [{ text: '[]' }] } }] };
    return { ok: true, json: async () => (String(url).includes('openai') ? openai : google) };
  });
});
afterEach(() => { delete global.fetch; });

describe('ChatGPT plugin request body', () => {
  // Missing fields must stay out of the JSON. Only tool calls can set effort.
  test.each([
    { model: 'gpt-6-luna', effort: 'none' },
    { model: 'gpt-6-luna-2026-01-01', effort: 'none' },
    { model: 'gpt-6-sol', effort: 'none' },
    { model: 'gpt-5.6', effort: 'none' },
    { model: 'gpt-5.6-sol', effort: 'none' },
    { model: 'gpt-5.6-terra', effort: 'none' },
    { model: 'gpt-5.6-luna', effort: 'none' },
    { model: 'gpt-5.5', effort: 'none' },
    { model: 'gpt-5.4-mini' },
    { model: 'gpt-5-mini' },
    { model: 'gpt-5' },
    { model: 'gpt-5.1' },
    { model: 'o3-mini' },
    { model: 'o4-mini' },
    { model: 'gpt-6-astra' },
    { model: 'gpt-6-luna-future' },
    { model: 'gpt-6.1-sol' },
    { model: undefined, temperature: 0.7 },
    { model: 'gpt-4o-mini', temperature: 0.7 },
    { model: 'gpt-4.1', temperature: 0.7 },
    { model: 'gpt-5-chat-latest', temperature: 0.7 },
    { model: 'future-model', temperature: 0.7 },
  ])('$model in tool chat, plain chat and generation', async ({ model, temperature, effort }) => {
    const config = { apiKey: 'k', model };
    function expectOptions(reasoningEffort) {
      expect(lastBody.model).toBe(model || 'gpt-4o-mini');
      expect(lastBody.temperature).toBe(temperature);
      expect(lastBody.reasoning_effort).toBe(reasoningEffort);
    }

    await chatgpt.chat(MESSAGES, [TOOL], config);
    expectOptions(effort);
    expect(lastBody.tools).toEqual([{ type: 'function', function: TOOL }]);
    expect(lastBody.tool_choice).toBe('auto');

    await chatgpt.chat(MESSAGES, [], config);
    expectOptions(undefined);
    expect(lastBody).not.toHaveProperty('tools');
    expect(lastBody).not.toHaveProperty('tool_choice');

    await chatgpt.generate('prompt', config);
    expectOptions(undefined);
    expect(lastBody).not.toHaveProperty('tools');
    expect(lastBody).not.toHaveProperty('tool_choice');
  });
});

describe('Gemini plugin request body', () => {
  test('an empty tools list sends no tools', async () => {
    await gemini.chat(MESSAGES, [], { apiKey: 'k' }).catch(() => {});
    expect(lastBody).not.toHaveProperty('tools');
  });

  test('real tools are sent as functionDeclarations', async () => {
    await gemini.chat(MESSAGES, [TOOL], { apiKey: 'k' }).catch(() => {});
    expect(lastBody.tools[0].functionDeclarations).toHaveLength(1);
  });
});

// The key goes in the x-goog-api-key header, never the URL: anything that
// logs a request URL (proxies, the network inspector, an error quoting the
// URL) would log it (#1575).
describe('Gemini plugin sends its API key in a header', () => {
  let calls;
  beforeEach(() => {
    calls = [];
    global.fetch = jest.fn(async (url, init) => {
      calls.push({ url: String(url), init: init || {} });
      const google = { candidates: [{ content: { parts: [{ text: '[]' }] } }], models: [] };
      return { ok: true, json: async () => google };
    });
  });

  const KEY = 'test-key-123';
  test.each([
    ['chat', () => gemini.chat(MESSAGES, [], { apiKey: KEY })],
    ['generate', () => gemini.generate('prompt', { apiKey: KEY })],
    ['listModels', () => gemini.listModels({ apiKey: KEY })],
  ])('%s', async (_name, run) => {
    await run().catch(() => {});
    expect(calls).toHaveLength(1);
    expect(calls[0].url).not.toContain(KEY);
    expect(calls[0].url).not.toMatch(/[?&]key=/);
    expect(calls[0].init.headers['x-goog-api-key']).toBe(KEY);
  });
});
