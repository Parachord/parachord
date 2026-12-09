// src/renderer/lib/merge-queue-add-calls.js: one queue_add per model turn.
//
// A model sometimes answers "add these tracks" with several queue_add calls
// in one turn, which used to add N times the tracks asked for, so
// AIChatService runs them as one call holding every call's tracks. The turn
// it records in the conversation must list the same calls it ran: each
// provider pairs every call with an answer, and a call with none is refused
// (Gemini: function response parts must match the function call parts;
// Claude and OpenAI: a tool_use / tool_call id with no result), so the
// conversation broke on its next message. Was inline in app.js, which ran the
// merged list but recorded the original one.
//
// The merged call keeps the first queue_add's place and id: Gemini puts its
// thoughtSignature on the turn's first call part, and it has to go back on
// that part. The calls passed in are not changed.
//
// Pure; loads under plain Node.

'use strict';

function mergeQueueAddCalls(calls) {
  const list = Array.isArray(calls) ? calls : [];
  const queueAdds = list.filter((c) => c && c.name === 'queue_add');
  if (queueAdds.length < 2) return list;
  const tracks = queueAdds.flatMap((c) => (c.arguments && c.arguments.tracks) || []);
  const first = queueAdds[0];
  const merged = { ...first, arguments: { ...first.arguments, tracks } };
  return list.filter((c) => c === first || !queueAdds.includes(c)).map((c) => (c === first ? merged : c));
}

module.exports = { mergeQueueAddCalls };
