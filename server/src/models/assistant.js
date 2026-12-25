const pool = require('../db/pool');

/* ── Conversations ── */

async function findConversations(user_id, search = null) {
  const { rows } = await pool.query(
    `SELECT c.id, c.title, c.created_at, c.updated_at FROM assistant_conversations c
     WHERE c.user_id = $1 AND ($2::text IS NULL OR c.title ILIKE '%' || $2 || '%' OR EXISTS (
       SELECT 1 FROM assistant_turns t WHERE t.conversation_id = c.id AND (t.question ILIKE '%' || $2 || '%' OR t.answer ILIKE '%' || $2 || '%')
     ))
     ORDER BY c.updated_at DESC LIMIT 200`,
    [user_id, search]
  );
  return rows;
}

async function findConversation(id, user_id) {
  const { rows } = await pool.query(
    'SELECT id, title, created_at, updated_at FROM assistant_conversations WHERE id = $1 AND user_id = $2', [id, user_id]
  );
  return rows[0] || null;
}

async function createConversation(user_id, title) {
  const { rows } = await pool.query(
    'INSERT INTO assistant_conversations (user_id, title) VALUES ($1, $2) RETURNING id, title, created_at, updated_at', [user_id, title]
  );
  return rows[0];
}

/** Returns the new title, null when there is no such conversation. */
async function renameConversation(id, user_id, title) {
  const { rows } = await pool.query(
    'UPDATE assistant_conversations SET title = $3 WHERE id = $1 AND user_id = $2 RETURNING title', [id, user_id, title]
  );
  return rows[0]?.title || null;
}

async function deleteConversation(id, user_id) {
  const { rowCount } = await pool.query('DELETE FROM assistant_conversations WHERE id = $1 AND user_id = $2', [id, user_id]);
  return rowCount > 0;
}

async function findTurns(conversation_id) {
  const { rows } = await pool.query('SELECT * FROM assistant_turns WHERE conversation_id = $1 ORDER BY id', [conversation_id]);
  return rows;
}

async function createTurn(conversation_id, question) {
  const { rows } = await pool.query(
    `WITH touched AS (UPDATE assistant_conversations SET updated_at = NOW() WHERE id = $1)
     INSERT INTO assistant_turns (conversation_id, question) VALUES ($1, $2) RETURNING *`,
    [conversation_id, question]
  );
  return rows[0];
}

async function finishTurn({ id, answer, steps, model_messages, status, error, finished_at }) {
  await pool.query(
    `UPDATE assistant_turns SET answer = $2, steps = $3, model_messages = $4, status = $5, error = $6, finished_at = $7 WHERE id = $1`,
    [id, answer, JSON.stringify(steps), JSON.stringify(model_messages), status, error || null, finished_at]
  );
}

async function deleteLastTurn(conversation_id) {
  await pool.query(
    'DELETE FROM assistant_turns WHERE id = (SELECT MAX(id) FROM assistant_turns WHERE conversation_id = $1)', [conversation_id]
  );
}

/* ── Settings and spending ── */

async function getSettings() {
  const { rows } = await pool.query(
    `SELECT assistant_language AS language, assistant_alerts AS alerts, assistant_budget_usd::float8 AS budget_usd
     FROM global_settings WHERE id = 1`
  );
  return rows[0] || { language: 'fr', alerts: 'ALL', budget_usd: 10 };
}

async function saveSettings({ language, alerts, budget_usd }) {
  await pool.query(
    `UPDATE global_settings SET assistant_language = COALESCE($1, assistant_language), assistant_alerts = COALESCE($2, assistant_alerts),
       assistant_budget_usd = COALESCE($3, assistant_budget_usd) WHERE id = 1`,
    [language ?? null, alerts ?? null, budget_usd ?? null]
  );
}

async function addUsage({ purpose, input, output, cost }) {
  await pool.query(
    'INSERT INTO assistant_usage (purpose, input_tokens, output_tokens, cost_usd) VALUES ($1, $2, $3, $4)', [purpose, input, output, cost]
  );
}

/** What was spent since the first of the month, and the limit. */
async function getSpending() {
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(cost_usd), 0)::float8 AS spent_usd FROM assistant_usage
     WHERE created_at >= date_trunc('month', NOW() AT TIME ZONE 'Africa/Tunis') AT TIME ZONE 'Africa/Tunis'`
  );
  return { ...rows[0], budget_usd: (await getSettings()).budget_usd };
}

/* ── Flash messages ── */

const SAME_SUBJECT_DAYS = 7;
const SAME_TOPIC_DAYS = 2;
const EXPIRES_HOURS = 36;      // a message nobody saw by then is old news
const QUIET_MINUTES = 30;      // between two messages on screen
const MAX_A_DAY = 4;

/** Leaves out what was said lately, and the topics the user does not want. */
async function withoutKnown(signals) {
  const { rows } = await pool.query(
    `SELECT topic, subject, created_at > NOW() - make_interval(days => $2) AS is_recent FROM assistant_alerts
     WHERE created_at > NOW() - make_interval(days => $1)
     UNION ALL SELECT topic, NULL, true FROM assistant_mutes WHERE until > NOW()`,
    [SAME_SUBJECT_DAYS, SAME_TOPIC_DAYS]
  );
  return signals.filter((s) => !rows.some((r) => r.topic === s.topic && (r.is_recent || r.subject === s.subject)));
}

async function addAlerts(alerts) {
  for (const a of alerts) {
    await pool.query(
      `INSERT INTO assistant_alerts (topic, subject, level, title, message, question, link_url) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [a.topic, a.subject.slice(0, 200), a.level, a.title.slice(0, 120), a.message, a.question, a.link_url]
    );
  }
}

const ALERT = 'a.id, a.topic, a.level, a.title, a.message, a.question, a.link_url, a.created_at';

async function findRecentAlerts(days) {
  const { rows } = await pool.query(
    `SELECT ${ALERT} FROM assistant_alerts a WHERE a.created_at > NOW() - make_interval(days => $1) ORDER BY a.created_at DESC`, [days]
  );
  return rows;
}

/** Those still open, for the assistant's page. */
async function findOpenAlerts() {
  const { rows } = await pool.query(
    `SELECT ${ALERT} FROM assistant_alerts a WHERE a.closed_at IS NULL AND a.created_at > NOW() - INTERVAL '3 days'
     ORDER BY array_position(ARRAY['URGENT', 'WARNING', 'INSIGHT'], a.level::text), a.created_at DESC LIMIT 3`
  );
  return rows;
}

/** The one to show now, or null: never two in a row, and only a few a day. An urgent one does not wait. */
async function nextAlert() {
  const { rows } = await pool.query(
    `WITH shown AS (
       SELECT COALESCE(MAX(shown_at) > NOW() - make_interval(mins => $2), false) AS lately,
              COUNT(*) FILTER (WHERE (shown_at AT TIME ZONE 'Africa/Tunis')::date = (NOW() AT TIME ZONE 'Africa/Tunis')::date) >= $3 AS enough
       FROM assistant_alerts WHERE shown_at IS NOT NULL
     )
     SELECT ${ALERT} FROM assistant_alerts a, shown, global_settings g
     WHERE g.id = 1 AND a.shown_at IS NULL AND a.closed_at IS NULL AND a.created_at > NOW() - make_interval(hours => $1)
       AND a.topic NOT IN (SELECT topic FROM assistant_mutes WHERE until > NOW())
       AND (g.assistant_alerts = 'ALL' OR (g.assistant_alerts = 'IMPORTANT' AND a.level <> 'INSIGHT'))
       AND (a.level = 'URGENT' OR NOT (shown.lately OR shown.enough))
     ORDER BY array_position(ARRAY['URGENT', 'WARNING', 'INSIGHT'], a.level::text), a.created_at LIMIT 1`,
    [EXPIRES_HOURS, QUIET_MINUTES, MAX_A_DAY]
  );
  return rows[0] || null;
}

async function markShown(id) {
  await pool.query('UPDATE assistant_alerts SET shown_at = COALESCE(shown_at, NOW()) WHERE id = $1', [id]);
}

async function closeAlert(id) {
  await pool.query('UPDATE assistant_alerts SET closed_at = COALESCE(closed_at, NOW()), shown_at = COALESCE(shown_at, NOW()) WHERE id = $1', [id]);
}

/** Not this kind of message for a month. */
async function muteTopicOf(id) {
  await pool.query(
    `INSERT INTO assistant_mutes (topic, until) SELECT topic, NOW() + INTERVAL '30 days' FROM assistant_alerts WHERE id = $1
     ON CONFLICT (topic) DO UPDATE SET until = EXCLUDED.until`, [id]
  );
  await closeAlert(id);
}

async function findMutes() {
  const { rows } = await pool.query('SELECT topic, until FROM assistant_mutes WHERE until > NOW() ORDER BY topic');
  return rows;
}

async function unmute(topic) {
  await pool.query('DELETE FROM assistant_mutes WHERE topic = $1', [topic]);
}

async function findSuperAdminId() {
  const { rows } = await pool.query(`SELECT id FROM users WHERE role = 'SUPER_ADMIN' AND is_active ORDER BY created_at LIMIT 1`);
  return rows[0]?.id || null;
}

module.exports = {
  findConversations, findConversation, createConversation, renameConversation, deleteConversation,
  findTurns, createTurn, finishTurn, deleteLastTurn,
  getSettings, saveSettings, addUsage, getSpending,
  withoutKnown, addAlerts, findRecentAlerts, findOpenAlerts, nextAlert, markShown, closeAlert, muteTopicOf, findMutes, unmute, findSuperAdminId,
};
