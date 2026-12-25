const deepseek = require('./deepseek');
const tools = require('./tools');
const assistantModel = require('../../models/assistant');

const MAX_ROUNDS = 12;
const CHARS_PER_TOKEN = 3; // only for an answer stopped before DeepSeek told its size

function estimateUsage(messages, message) {
  return {
    prompt_tokens: Math.round(JSON.stringify(messages).length / CHARS_PER_TOKEN),
    completion_tokens: Math.round((message.content.length + message.reasoning_content.length) / CHARS_PER_TOKEN),
  };
}

async function checkBudget() {
  const { spent_usd, budget_usd } = await assistantModel.getSpending();
  if (spent_usd >= budget_usd) {
    throw deepseek.failure(`Le plafond de ${budget_usd} $ pour ce mois est atteint. Vous pouvez l'augmenter dans les réglages de l'assistant.`);
  }
}

/**
 * Lets the model read what it needs, then answer. `messages` grows with everything said on the way: DeepSeek
 * wants its own reasoning and tool calls back in every later request.
 * `effort`: 'none' answers at once; 'low' and 'high' let the model think first.
 * Returns { answer, title, stopped }.
 */
async function run({ system, messages, purpose, effort, wantsTitle = false, maxRounds = MAX_ROUNDS, context, signal, onText, onRestart, onSteps }) {
  let title = null;
  for (let round = 0; ; round++) {
    await checkBudget();
    const sent = [{ role: 'system', content: system }, ...messages];
    const { message, title: given, usage, finish } = await deepseek.complete({
      messages: sent, tools: tools.definitions, tool_choice: round < maxRounds ? 'auto' : 'none',
      ...(effort === 'none' ? { thinking: { type: 'disabled' }, max_tokens: 8_000 } : { thinking: { type: 'enabled' }, reasoning_effort: effort, max_tokens: 32_000 }),
      ...(wantsTitle && !title ? { title: { enabled: true } } : {}),
    }, { signal, onText });
    title ??= given;
    const used = usage || estimateUsage(sent, message);
    await assistantModel.addUsage({ purpose, input: used.prompt_tokens, output: used.completion_tokens, cost: deepseek.costOf(used) });

    if (finish === 'stopped') {
      messages.push({ role: 'assistant', content: message.content || '(réponse interrompue)', reasoning_content: message.reasoning_content });
      return { answer: message.content, title, stopped: true };
    }
    if (!message.tool_calls) {
      if (!message.content.trim()) throw deepseek.failure('DeepSeek n\'a rien répondu. Réessayez.');
      messages.push(message);
      return { answer: message.content, title, stopped: false };
    }

    if (message.content) onRestart?.(); // words said before looking something up are not the answer
    const calls = message.tool_calls;
    onSteps?.(calls.map((call) => ({ id: call.id, label: tools.labelOf(call.function), state: 'RUNNING' })));
    const results = await Promise.all(calls.map(async (call) => {
      const { label, result, failed } = await tools.runTool(call.function, context);
      onSteps?.([{ id: call.id, label, state: failed ? 'FAILED' : 'DONE' }]);
      return { role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) };
    }));
    messages.push(message, ...results);
  }
}

module.exports = { run };
