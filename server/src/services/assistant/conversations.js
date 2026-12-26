const assistantModel = require('../../models/assistant');
const agent = require('./agent');
const prompt = require('./prompt');
const deepseek = require('./deepseek');
const snapshot = require('./snapshot');
const { TIME_ZONE } = require('./format');

// An answer is written here, not in the request that asked for it: closing the page or losing the network
// does not lose it, and the page picks it up again when it comes back.
const running = new Map(); // conversation id -> { turn, user_id, listeners, controller }

const FIGURES_PATIENCE_MS = 1_500;
const MAX_HISTORY_CHARS = 400_000; // about 130 000 tokens: older turns are left out beyond

/** The turns sent back to the model: the latest ones, whole. */
function recentMessages(turns) {
  const kept = [];
  let size = 0;
  for (const { model_messages } of [...turns].reverse()) {
    size += JSON.stringify(model_messages).length;
    if (size > MAX_HISTORY_CHARS) break;
    kept.unshift(...model_messages);
  }
  return kept;
}

/** The question with the date, and the latest figures: most answers then need nothing else to be read. */
async function questionFor(text, { deep, language }) {
  const now = new Date().toLocaleString('fr-FR', { dateStyle: 'full', timeStyle: 'short', timeZone: TIME_ZONE });
  const figures = await Promise.race([
    snapshot.get().catch((err) => { console.error('[assistant] snapshot failed:', err.message); return null; }),
    new Promise((resolve) => setTimeout(resolve, FIGURES_PATIENCE_MS, null)), // the model can still look them up
  ]);
  return { role: 'user', content: `[${now}]\n${figures ? `<releve>${figures}</releve>\n` : ''}${text}${deep ? `\n\n${prompt.thinkingRule(language)}` : ''}` };
}

function publicTurn({ id, question, answer, steps, status, error, created_at, finished_at }) {
  return { id, question, answer, steps, status, error, created_at, finished_at };
}

function send(run, event) {
  run.listeners.forEach((listener) => listener(event));
}

/** Gives a new conversation a better title than its question. Goes on beside the answer, and may fail. */
async function name(run) {
  const { conversation_id, question } = run.turn;
  try {
    const title = await agent.suggestTitle(question);
    if (!title) return;
    run.title = await assistantModel.renameConversation(conversation_id, run.user_id, title);
    if (running.get(conversation_id) === run) send(run, { type: 'title', title: run.title });
  } catch (err) {
    console.error('[assistant] no title:', err.message);
  }
}

/** What the model thinks is kept among the steps, in the order things happened. */
function addThought(run, text, { isNew }) {
  const { steps } = run.turn;
  if (isNew) {
    endThought(run);
    steps.push({ id: `thought-${steps.length}`, kind: 'THOUGHT', text: '', state: 'RUNNING', started_at: Date.now() });
    send(run, { type: 'steps', steps });
  }
  const thought = steps.at(-1);
  thought.text += text;
  send(run, { type: 'thought', id: thought.id, text });
}

/** It stopped thinking: to read something, to answer, or because it was told to. */
function endThought(run) {
  const thought = run.turn.steps.at(-1);
  if (thought?.kind !== 'THOUGHT' || thought.state !== 'RUNNING') return;
  thought.state = 'DONE';
  thought.ms = Date.now() - thought.started_at;
  send(run, { type: 'steps', steps: run.turn.steps });
}

async function write(run, { deep }) {
  const { turn } = run;
  const fresh = [{ role: 'user', content: turn.question }];
  try {
    const { language } = await assistantModel.getSettings();
    const [asked, turns] = await Promise.all([questionFor(turn.question, { deep, language }), assistantModel.findTurns(turn.conversation_id)]);
    fresh[0] = asked;
    const history = recentMessages(turns.filter((t) => t.id !== turn.id));
    const messages = [...history, asked];
    const { answer, stopped } = await agent.run({
      system: prompt.chat(language), messages, purpose: 'CHAT', effort: deep ? 'low' : 'none',
      context: { user_id: run.user_id }, signal: run.controller.signal,
      onThought: (text, options) => addThought(run, text, options),
      onText: (text) => { endThought(run); turn.answer += text; send(run, { type: 'text', text }); },
      onRestart: () => { turn.answer = ''; send(run, { type: 'restart' }); },
      onSteps: (steps) => {
        endThought(run);
        for (const step of steps) {
          const known = turn.steps.find((s) => s.id === step.id);
          if (known) Object.assign(known, step);
          else turn.steps.push(step);
        }
        send(run, { type: 'steps', steps: turn.steps });
      },
    });
    fresh.splice(0, 1, ...messages.slice(history.length));
    turn.answer = answer;
    turn.status = stopped ? 'STOPPED' : 'DONE';
  } catch (err) {
    if (!err.isForUser) console.error('[assistant] answer failed:', err);
    turn.status = 'ERROR';
    turn.error = err.isForUser ? err.message : 'Une erreur est survenue. Réessayez.';
    // Later questions need a complete exchange, even when this one failed
    fresh.push({ role: 'assistant', content: turn.answer || '(réponse interrompue par une erreur)', reasoning_content: '' });
  }
  endThought(run);
  turn.finished_at = new Date();
  turn.steps.forEach((s) => { if (s.state === 'RUNNING') s.state = 'FAILED'; });
  try {
    await assistantModel.finishTurn({ ...turn, model_messages: fresh });
  } catch (err) {
    console.error('[assistant] answer not saved:', err.message);
  }
  running.delete(turn.conversation_id);
  send(run, { type: 'done', turn: publicTurn(turn), title: run.title });
}

const MAX_AT_ONCE = 3;

/** Why this question cannot be answered now, null when it can. */
function busyReason(user_id, conversation_id) {
  if (running.has(conversation_id)) return 'Une réponse est déjà en cours dans cette conversation.';
  const count = [...running.values()].filter((run) => run.user_id === user_id).length;
  return count >= MAX_AT_ONCE ? 'Plusieurs réponses sont déjà en cours. Attendez la fin de l\'une d\'elles.' : null;
}

/** Starts answering. `replaceLast` asks again, or asks something else, in place of the last question. */
async function ask({ user_id, conversation_id, text, deep, replaceLast }) {
  if (!deepseek.isConfigured()) return { status: 503, error: 'L\'assistant n\'est pas encore relié à DeepSeek.' };
  const busy = busyReason(user_id, conversation_id);
  if (busy) return { status: 409, error: busy };

  let conversation = conversation_id ? await assistantModel.findConversation(conversation_id, user_id) : null;
  if (conversation_id && !conversation) return { status: 404, error: 'Conversation introuvable.' };
  const isNew = !conversation;
  conversation ??= await assistantModel.createConversation(user_id, text.replace(/\s+/g, ' ').slice(0, 80));

  const run = { turn: null, user_id, listeners: new Set(), controller: new AbortController(), title: null };
  running.set(conversation.id, run); // before anything else: a second click must find it busy
  try {
    if (replaceLast) await assistantModel.deleteLastTurn(conversation.id);
    run.turn = await assistantModel.createTurn(conversation.id, text);
  } catch (err) {
    running.delete(conversation.id);
    throw err;
  }
  write(run, { deep });
  if (isNew) name(run);
  return { conversation, turn: publicTurn(run.turn) };
}

async function open(id, user_id) {
  const conversation = await assistantModel.findConversation(id, user_id);
  if (!conversation) return null;
  const run = running.get(id);
  const turns = (await assistantModel.findTurns(id)).map((turn) => {
    if (run?.turn?.id === turn.id) return publicTurn(run.turn);
    // The server restarted while it was writing
    return publicTurn(turn.status === 'RUNNING' ? { ...turn, status: 'ERROR', error: 'La réponse a été interrompue. Réessayez.' } : turn);
  });
  return { conversation, turns };
}

/** Follows the answer being written: `listener` gets what is there already, then every change. Null if nothing is. */
function follow(id, user_id, listener) {
  const run = running.get(id);
  if (!run?.turn || run.user_id !== user_id) return null;
  listener({ type: 'state', turn: publicTurn(run.turn) });
  run.listeners.add(listener);
  return () => run.listeners.delete(listener);
}

function stop(id, user_id) {
  const run = running.get(id);
  if (run?.user_id === user_id) run.controller.abort();
}

module.exports = { ask, open, follow, stop };
