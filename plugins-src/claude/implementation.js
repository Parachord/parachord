// Source of truth for plugins/claude.axe v1.0.0.
// Imported from the .axe by `node scripts/build-axes.js --import`.
// Edit here, bump manifest.version in manifest.json, then run `node scripts/build-axes.js`.
// The functions materialize fully isolated (resolver-loader.js uses
// new Function) — no shared scope between them; helpers must be embedded per function.
module.exports = {
  listModels: async function (config) {
    if (!config.apiKey) return [];
    const response = await fetch('https://api.anthropic.com/v1/models?limit=1000', {
      headers: {
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
      },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    return (data.data || []).map((m) => ({ value: m.id, label: m.display_name || m.id }));
  },
  chat: async function (messages, tools, config) {
    if (!config.apiKey) {
      throw new Error('API key is required');
    }

    // Every model this plug-in used to offer has been retired by Anthropic
    // (Sonnet 3.5 in 2025, Haiku 3.5 in February 2026, Sonnet 4 in June
    // 2026), and the API answers a retired id with "model not found". A
    // saved one is sent as the current default instead.
    const DEFAULT_MODEL = 'claude-opus-5-5';
    const RETIRED = [
      'claude-sonnet-4-20250514',
      'claude-3-5-sonnet-20241022',
      'claude-3-5-haiku-20241022',
    ];
    const model =
      config.model && RETIRED.indexOf(config.model) === -1 ? config.model : DEFAULT_MODEL;

    // Convert messages to Claude format
    // Claude uses 'user' and 'assistant' roles, system goes separately
    let systemPrompt = '';
    const claudeMessages = [];

    for (const msg of messages) {
      if (msg.role === 'system') {
        systemPrompt = msg.content;
      } else if (msg.role === 'user') {
        claudeMessages.push({ role: 'user', content: msg.content });
      } else if (msg.role === 'assistant') {
        // Handle assistant messages with tool calls
        if (msg.tool_calls && msg.tool_calls.length > 0) {
          const content = [];
          if (msg.content) {
            content.push({ type: 'text', text: msg.content });
          }
          for (const tc of msg.tool_calls) {
            content.push({
              type: 'tool_use',
              id: tc.id || tc.name,
              name: tc.name,
              input: tc.arguments,
            });
          }
          claudeMessages.push({ role: 'assistant', content });
        } else {
          claudeMessages.push({ role: 'assistant', content: msg.content });
        }
      } else if (msg.role === 'tool') {
        // Tool results go back as a user message of tool_result blocks: the
        // answers to one assistant turn's calls together, in one message.
        const block = {
          type: 'tool_result',
          tool_use_id: msg.tool_call_id,
          content: msg.content,
        };
        const last = claudeMessages[claudeMessages.length - 1];
        if (
          last &&
          last.role === 'user' &&
          Array.isArray(last.content) &&
          last.content.every((b) => b.type === 'tool_result')
        ) {
          last.content.push(block);
        } else {
          claudeMessages.push({ role: 'user', content: [block] });
        }
      }
    }

    // Convert tools to Claude format
    const claudeTools =
      tools && tools.length > 0
        ? tools.map((t) => ({
            name: t.name,
            description: t.description,
            input_schema: t.parameters,
          }))
        : undefined;

    // Build request
    const body = {
      model: model,
      // Current models think before they answer, and the thinking counts
      // against max_tokens: 1024 cut answers off.
      max_tokens: 16000,
      messages: claudeMessages,
    };

    if (systemPrompt) {
      body.system = systemPrompt;
    }

    if (claudeTools && claudeTools.length > 0) {
      body.tools = claudeTools;
    }

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const text = await response.text();
      // Parse error response for user-friendly message
      try {
        const errorData = JSON.parse(text);
        const errorMsg = errorData.error?.message || errorData.message || text;
        const errorType = errorData.error?.type || '';

        // Map common errors to friendly messages
        if (errorType === 'authentication_error' || errorMsg.includes('invalid x-api-key')) {
          throw new Error('Invalid API key. Please check your Claude API key in settings.');
        }
        if (errorType === 'invalid_request_error' && errorMsg.includes('credit')) {
          throw new Error(
            'No API credits remaining. Please add credits to your Anthropic account.',
          );
        }
        if (response.status === 429) {
          throw new Error('Rate limit reached. Please wait a moment and try again.');
        }
        if (response.status === 529 || errorMsg.includes('overloaded')) {
          throw new Error('Claude is currently overloaded. Please try again in a few moments.');
        }
        throw new Error(errorMsg);
      } catch (parseErr) {
        if (parseErr.message && !parseErr.message.includes('JSON')) {
          throw parseErr;
        }
        throw new Error(`Claude API error (${response.status})`);
      }
    }

    const data = await response.json();

    // Parse response
    let content = '';
    let toolCalls = null;

    if (data.content && Array.isArray(data.content)) {
      for (const block of data.content) {
        if (block.type === 'text') {
          content += block.text;
        } else if (block.type === 'tool_use') {
          if (!toolCalls) toolCalls = [];
          toolCalls.push({
            id: block.id,
            name: block.name,
            arguments: block.input,
          });
        }
      }
    }

    return {
      content: content,
      toolCalls: toolCalls,
    };
  },
};
