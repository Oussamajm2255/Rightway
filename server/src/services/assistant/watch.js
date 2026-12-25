const deepseek = require('./deepseek');
const agent = require('./agent');
const prompt = require('./prompt');
const { findSignals } = require('./signals');
const assistantModel = require('../../models/assistant');

// The flash messages: a few times a day, the most useful facts become at most two short messages.
const MAX_AT_ONCE = 2;
const LEVELS = ['INSIGHT', 'WARNING', 'URGENT'];
const RESEARCH_ROUNDS = 5;

const isText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

/** The model's choice, or null when it cannot be used. A message always rests on one of the signals. */
function readChoice(answer, signals) {
  let chosen;
  try {
    chosen = JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)).messages;
  } catch {
    return null;
  }
  if (!Array.isArray(chosen)) return null;
  const used = new Set();
  return chosen.flatMap((c) => {
    const signal = signals[c.constat - 1];
    if (!signal || used.has(signal) || !isText(c.titre, 120) || !isText(c.message, 400) || !isText(c.question, 300)) return [];
    used.add(signal);
    return [{ ...signal, level: LEVELS.includes(c.niveau) ? c.niveau : signal.level, title: c.titre.trim(), message: c.message.trim(), question: c.question.trim() }];
  }).slice(0, MAX_AT_ONCE);
}

async function choose(signals, recent, language) {
  const constats = signals.map((s, i) => ({ numero: i + 1, niveau: s.level, constat: s.title, detail: s.message, faits: s.facts }));
  const { answer } = await agent.run({
    system: prompt.watch(language, MAX_AT_ONCE), purpose: 'WATCH', effort: 'low', maxRounds: RESEARCH_ROUNDS,
    messages: [{ role: 'user', content: JSON.stringify({ constats, deja_envoyes: recent.map((a) => ({ le: a.created_at, titre: a.title, message: a.message })) }) }],
    context: { user_id: await assistantModel.findSuperAdminId() }, signal: AbortSignal.timeout(5 * 60_000),
  });
  return readChoice(answer, signals);
}

/** Looks at the activity and prepares the next flash messages. Returns how many. */
async function look() {
  if (!deepseek.isConfigured()) return 0;
  const { alerts, language } = await assistantModel.getSettings();
  if (alerts === 'NONE') return 0;

  const signals = await assistantModel.withoutKnown(await findSignals());
  const wanted = alerts === 'IMPORTANT' ? signals.filter((s) => s.level !== 'INSIGHT') : signals;
  if (!wanted.length) return 0;

  let chosen = null;
  try {
    chosen = await choose(wanted, await assistantModel.findRecentAlerts(7), language);
  } catch (err) {
    console.error('[assistant] watch without the model:', err.message);
  }
  // DeepSeek is unreachable or the month's budget is spent: only what matters most, in the words of the check itself
  chosen ??= wanted.filter((s) => s.level !== 'INSIGHT').slice(0, 1);
  await assistantModel.addAlerts(chosen);
  return chosen.length;
}

module.exports = { look };
