// The .axe loader binds each method to the same plug-in instance.
module.exports = {
  completionOptions: function (model, hasTools) {
    // Chat Completions requires effort 'none' for function calls on these
    // models. They default to 'medium'. GPT-5.4 already defaults to 'none'.
    // https://developers.openai.com/api/docs/guides/migrate-to-responses
    const family = model.toLowerCase().replace(/-\d{4}-\d{2}-\d{2}$/, '');
    const needsNoReasoning = [
      'gpt-5.5', 'gpt-5.6', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna',
      'gpt-6-sol', 'gpt-6-luna',
    ].includes(family);
    if (hasTools && needsNoReasoning) return { reasoning_effort: 'none' };

    // Some reasoning models reject a custom temperature. Keep the API default.
    if (/^(o\d|gpt-5(?!-chat)|gpt-6(?:[.-]|$))/.test(family)) return {};
    return { temperature: 0.7 };
  },
  generate: async function (prompt, config, listeningContext) {
    const apiKey = config.apiKey;
    if (!apiKey) throw new Error('OpenAI API key not configured');

    const model = config.model || 'gpt-4o-mini';

    let systemPrompt =
      'You are a music expert. Generate a playlist based on the user\'s request. Return ONLY a JSON array of objects with "title" and "artist" fields. No explanations, just the JSON array. Example: [{"title": "Song Name", "artist": "Artist Name"}]';

    if (listeningContext) {
      systemPrompt +=
        "\n\nUser's listening history for context:\n" + JSON.stringify(listeningContext);
    }

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: prompt },
        ],
        ...this.completionOptions(model, false),
      }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error?.message || `OpenAI API error: ${response.status}`);
    }

    const data = await response.json();
    const content = data.choices[0]?.message?.content || '[]';

    try {
      const jsonMatch = content.match(/\[\s*\{[\s\S]*\}\s*\]/);
      if (jsonMatch) {
        return JSON.parse(jsonMatch[0]);
      }
      return JSON.parse(content);
    } catch {
      console.error('Failed to parse ChatGPT response:', content);
      throw new Error('Could not parse playlist from response');
    }
  },
  listModels: async function (config) {
    const apiKey = config.apiKey;
    if (!apiKey) return [];
    const response = await fetch('https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const BLOCKLIST = [
      'dall-e',
      'whisper',
      'tts',
      'text-embedding',
      'babbage',
      'davinci',
      'canary',
      'moderation',
      'embedding',
    ];
    const models = (data.data || [])
      .filter((m) => !BLOCKLIST.some((prefix) => m.id.startsWith(prefix)))
      .filter(
        (m) => !m.id.includes('realtime') && !m.id.includes('audio') && !m.id.includes('transcri'),
      )
      .filter((m) => !/\d{4}-\d{2}-\d{2}|-\d{4}$|preview/.test(m.id))
      .sort((a, b) => a.id.localeCompare(b.id));
    return models.map((m) => ({ value: m.id, label: m.id }));
  },
  chat: async function (messages, tools, config) {
    const apiKey = config.apiKey;
    if (!apiKey) throw new Error('OpenAI API key not configured');

    const model = config.model || 'gpt-4o-mini';

    // OpenAI rejects an empty tools array (and tool_choice without tools)
    // with a 400, so a caller that wants a plain answer must send neither.
    const openaiTools =
      tools && tools.length > 0
        ? tools.map((tool) => ({
            type: 'function',
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
            },
          }))
        : undefined;

    // Convert messages to OpenAI format
    // Tool calls need type: 'function' and stringified arguments
    const openaiMessages = messages.map((msg) => {
      if (msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length > 0) {
        return {
          role: 'assistant',
          content: msg.content || null,
          tool_calls: msg.tool_calls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments:
                typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments),
            },
          })),
        };
      }
      return msg;
    });

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: model,
        messages: openaiMessages,
        tools: openaiTools,
        tool_choice: openaiTools ? 'auto' : undefined,
        ...this.completionOptions(model, !!openaiTools),
      }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error?.message || `OpenAI API error: ${response.status}`);
    }

    const data = await response.json();
    const choice = data.choices[0];
    const message = choice.message;

    const result = {
      content: message.content || '',
      toolCalls: null,
    };

    if (message.tool_calls && message.tool_calls.length > 0) {
      result.toolCalls = message.tool_calls.map((tc) => ({
        id: tc.id,
        name: tc.function.name,
        arguments: JSON.parse(tc.function.arguments),
      }));
    }

    return result;
  },
};
