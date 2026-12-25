// Thin client for Ollama's native tool-calling API.
const DEFAULT_URL = 'http://localhost:11434/api/chat';

/** Returns the raw response body, or throws after `timeoutMs` (caller maps that to a run lost, not an outcome). */
export async function callOllama({ model, systemPrompt, userPrompt, tool, timeoutMs = 30_000, url = DEFAULT_URL, fetchImpl = fetch }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }],
        tools: [tool],
        stream: false,
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Ollama answered HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `body` is the raw Ollama response. Returns the first tool call's arguments as a parsed object, `null` if
 * the model made no tool call (→ classifyToolCall reads this as "no_call"), or `undefined` if the model
 * tried to call a tool but the arguments were not valid JSON (→ classifyToolCall reads this as "parse_error").
 */
export function extractToolCall(body) {
  const calls = body?.message?.tool_calls;
  if (!Array.isArray(calls) || calls.length === 0) return null;
  const args = calls[0]?.function?.arguments;
  if (args == null) return undefined;
  if (typeof args !== 'string') return args;
  try {
    return JSON.parse(args);
  } catch {
    return undefined;
  }
}
