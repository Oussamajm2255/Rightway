// DeepSeek's chat API: https://api-docs.deepseek.com/api/create-chat-completion/
const BASE_URL = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-v4-pro';
const SMALL_MODEL = 'deepseek-flash';
const SILENCE_MS = 120_000; // it sends keep-alive lines while it is busy
const RETRY_MS = [1500, 5000];

// Dollars per million tokens at peak hours, half of it the rest of the time
const PRICES = {
  'deepseek-v4-pro': { cached: 0.044, input: 1.32, output: 3.96 },
  'deepseek-flash': { cached: 0.006, input: 0.3, output: 1.2 },
};

const isConfigured = () => Boolean(process.env.DEEPSEEK_API_KEY);

/** Peak hours: 01:00-04:00 and 06:00-10:00 UTC, Monday to Friday. */
function isPeak(date) {
  const day = date.getUTCDay();
  const hour = date.getUTCHours();
  return day >= 1 && day <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
}

function costOf(usage, date = new Date(), model = MODEL) {
  const price = PRICES[model] || PRICES['deepseek-v4-pro'];
  const cached = usage.prompt_cache_hit_tokens || 0;
  const dollars = (cached * price.cached + (usage.prompt_tokens - cached) * price.input + usage.completion_tokens * price.output) / 1e6;
  return isPeak(date) ? dollars : dollars / 2;
}

/** An error whose message can be shown to the user. */
function failure(message, { retry = false } = {}) {
  return Object.assign(new Error(message), { isForUser: true, retry });
}

function refusal(status) {
  if (status === 401) return failure('DeepSeek refuse la clé API. Vérifiez DEEPSEEK_API_KEY dans Railway.');
  if (status === 402) return failure('Le compte DeepSeek n\'a plus de crédit. Rechargez-le sur platform.deepseek.com.');
  if (status === 429 || status >= 500) return failure('DeepSeek est surchargé pour le moment. Réessayez dans une minute.', { retry: true });
  return failure('DeepSeek n\'a pas pu traiter cette demande.');
}

/** The `data:` lines of an event stream, without its comments. */
async function* readEvents(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (line.startsWith('data:')) yield line.slice(5).trim();
      else yield null; // still alive
    }
  }
}

function addToolCall(calls, part) {
  const call = calls[part.index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } };
  if (part.id) call.id = part.id;
  if (part.function?.name) call.function.name = part.function.name;
  if (part.function?.arguments) call.function.arguments += part.function.arguments;
}

async function request(body, { signal, onText, onThought }) {
  const silence = new AbortController();
  let timer;
  const stillAlive = () => { clearTimeout(timer); timer = setTimeout(() => silence.abort(), SILENCE_MS); };
  const message = { role: 'assistant', content: '', reasoning_content: '' };
  const calls = [];
  let usage = null;
  let finish = null;

  stillAlive();
  try {
    const response = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` },
      body: JSON.stringify({ model: MODEL, stream: true, ...body }),
      signal: AbortSignal.any([signal, silence.signal]),
    });
    if (!response.ok) {
      const { error } = await response.json().catch(() => ({}));
      console.error(`[assistant] DeepSeek answered ${response.status}: ${String(error?.message || '').slice(0, 300)}`);
      throw refusal(response.status);
    }
    for await (const event of readEvents(response.body)) {
      stillAlive();
      if (event === null || event === '[DONE]') continue;
      const chunk = JSON.parse(event);
      if (chunk.usage) usage = chunk.usage;
      const [choice] = chunk.choices || [];
      if (!choice) continue;
      const { delta = {} } = choice;
      if (delta.reasoning_content) {
        onThought?.(delta.reasoning_content, { isNew: !message.reasoning_content });
        message.reasoning_content += delta.reasoning_content;
      }
      if (delta.content) { message.content += delta.content; onText?.(delta.content); }
      (delta.tool_calls || []).forEach((part) => addToolCall(calls, part));
      if (choice.finish_reason) finish = choice.finish_reason;
    }
  } catch (err) {
    if (signal.aborted) { // stopped by the user: what was written so far is kept
      return { message, usage, finish: 'stopped' };
    }
    if (err.isForUser) throw err;
    console.error('[assistant] DeepSeek unreachable:', err.message);
    throw failure('La connexion avec DeepSeek a été coupée. Réessayez.', { retry: !message.content });
  } finally {
    clearTimeout(timer);
  }

  if (finish === 'content_filter') throw failure('DeepSeek a refusé de répondre à cette demande.');
  if (finish === 'insufficient_system_resource' || finish === 'aborted' || !finish) {
    throw failure('DeepSeek s\'est interrompu avant la fin. Réessayez.', { retry: !message.content });
  }
  if (calls.length) message.tool_calls = calls.filter(Boolean);
  return { message, usage, finish };
}

const wait = (ms, signal) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

/**
 * One answer of the model: { message, usage, finish }. `finish` is 'stopped' when `signal` ended it.
 * Tried again when DeepSeek is overloaded, as long as nothing was shown yet.
 */
async function complete(body, { signal, onText, onThought }) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request(body, { signal, onText, onThought });
    } catch (err) {
      if (!err.retry || attempt >= RETRY_MS.length) throw err;
      await wait(RETRY_MS[attempt], signal);
    }
  }
}

module.exports = { isConfigured, complete, costOf, failure, SMALL_MODEL };
