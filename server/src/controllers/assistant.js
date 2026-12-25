const { validationResult } = require('express-validator');
const assistantModel = require('../models/assistant');
const conversations = require('../services/assistant/conversations');
const deepseek = require('../services/assistant/deepseek');
const snapshot = require('../services/assistant/snapshot');
const { TOPICS } = require('../services/assistant/prompt');

const PING_MS = 10_000; // keeps the connection open while the model thinks

/** Checks the request, and answers for the errors nobody expected. */
const handle = (action) => async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
  try {
    await action(req, res);
  } catch (err) {
    console.error(`assistant ${req.method} ${req.path} error:`, err);
    if (!res.headersSent) res.status(500).json({ error: 'Erreur interne du serveur' });
  }
};

async function readSettings() {
  const [settings, spending, mutes] = await Promise.all([assistantModel.getSettings(), assistantModel.getSpending(), assistantModel.findMutes()]);
  return {
    ...settings, spent_usd: spending.spent_usd, is_configured: deepseek.isConfigured(),
    muted: mutes.map(({ topic }) => ({ topic, label: TOPICS[topic] || topic })),
  };
}

/** GET /api/assistant — what the page needs to start. */
const getHome = handle(async (req, res) => {
  snapshot.prepare(); // ready by the time a question is written
  const [settings, alerts, list] = await Promise.all([readSettings(), assistantModel.findOpenAlerts(), assistantModel.findConversations(req.user.id)]);
  res.json({ settings, alerts, conversations: list });
});

const listConversations = handle(async (req, res) => {
  res.json({ conversations: await assistantModel.findConversations(req.user.id, req.query.q || null) });
});

/** POST /api/assistant/ask — { text, conversation_id?, deep?, replace_last? }: the answer comes by /live. */
const ask = handle(async (req, res) => {
  const { text, conversation_id, deep, replace_last } = req.body;
  const { status, error, ...started } = await conversations.ask({
    user_id: req.user.id, text, conversation_id: conversation_id || null, deep: Boolean(deep), replaceLast: Boolean(replace_last && conversation_id),
  });
  if (error) return res.status(status).json({ error });
  res.status(201).json(started);
});

const getConversation = handle(async (req, res) => {
  const found = await conversations.open(req.params.id, req.user.id);
  if (!found) return res.status(404).json({ error: 'Conversation introuvable.' });
  res.json(found);
});

/** GET /api/assistant/conversations/:id/live — the answer as it is written, as server-sent events. */
const followAnswer = handle(async (req, res) => {
  const write = (event) => {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
    if (event.type === 'done') res.end();
  };
  const begin = () => res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
  begin();
  const leave = conversations.follow(req.params.id, req.user.id, write);
  if (!leave) return res.end(); // finished meanwhile: the page reads it again
  const ping = setInterval(() => res.write(': ping\n\n'), PING_MS);
  res.on('close', () => { clearInterval(ping); leave(); });
});

const stopAnswer = handle(async (req, res) => {
  conversations.stop(req.params.id, req.user.id);
  res.json({ message: 'Réponse arrêtée.' });
});

const renameConversation = handle(async (req, res) => {
  const title = await assistantModel.renameConversation(req.params.id, req.user.id, req.body.title);
  if (!title) return res.status(404).json({ error: 'Conversation introuvable.' });
  res.json({ title });
});

const deleteConversation = handle(async (req, res) => {
  conversations.stop(req.params.id, req.user.id);
  if (!(await assistantModel.deleteConversation(req.params.id, req.user.id))) return res.status(404).json({ error: 'Conversation introuvable.' });
  res.json({ message: 'Conversation supprimée.' });
});

const saveSettings = handle(async (req, res) => {
  await assistantModel.saveSettings(req.body);
  res.json({ settings: await readSettings() });
});

const unmuteTopic = handle(async (req, res) => {
  await assistantModel.unmute(req.params.topic);
  res.json({ settings: await readSettings() });
});

/** GET /api/assistant/flash — the message to show now, or null. */
const getFlash = handle(async (_req, res) => {
  res.json({ alert: await assistantModel.nextAlert() });
});

const alertAction = (action) => handle(async (req, res) => {
  await action(req.params.id);
  res.json({ message: 'Enregistré.' });
});

module.exports = {
  getHome, listConversations, ask, getConversation, followAnswer, stopAnswer, renameConversation, deleteConversation, saveSettings, unmuteTopic, getFlash,
  markShown: alertAction(assistantModel.markShown), closeAlert: alertAction(assistantModel.closeAlert), muteAlert: alertAction(assistantModel.muteTopicOf),
};
