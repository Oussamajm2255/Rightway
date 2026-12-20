const pool = require('../db/pool');

// The OS cuts long texts anyway, and a push payload is limited to 4 KB
const PUSH_BODY_MAX = 400;

/**
 * Notify a user. Whatever a Magasinier receives is also sent to the Super
 * Admins, so they can follow the depot without being the livraison's creator.
 * mirror: false is for answers to the Magasinier's own requests.
 */
async function create(user_id, message, livraison_id = null, link_url = null, { mirror = true } = {}) {
  const { rows } = await pool.query(
    `INSERT INTO notifications (user_id, message, livraison_id, link_url)
     SELECT u.id, $2::text, $3::uuid, $4::text
     FROM users u
     WHERE u.id = $1
        OR ($5 AND u.role = 'SUPER_ADMIN' AND u.is_active
            AND EXISTS (SELECT 1 FROM users m WHERE m.id = $1 AND m.role = 'MAGASINIER'))
     RETURNING *`,
    [user_id, message, livraison_id, link_url, mirror]
  );
  for (const notification of rows) push(notification);
  return rows.find((n) => n.user_id === user_id);
}

function push({ id, user_id, message, livraison_id, link_url }) {
  // Push deep-links to link_url when set, else the livraison, else home.
  const url = link_url || (livraison_id ? `/livraisons/${livraison_id}` : '/');

  // Fire-and-forget push notification to the user's device(s)
  // Lazy-required to avoid circular dependency at module init time
  try {
    const { sendToUser } = require('../services/pushService');
    sendToUser(user_id, {
      title: 'Right Way',
      body: message.length > PUSH_BODY_MAX ? `${message.slice(0, PUSH_BODY_MAX - 1)}…` : message,
      url,
      // One tag per notification: a shared tag makes a new one replace the last
      tag: `notif-${id}`,
    }).catch(() => {});
  } catch (_) { /* push service unavailable — not critical */ }
}

/**
 * Notify every active SUPER_ADMIN with the same message + optional deep link.
 * Used for system events like auto-prélèvements awaiting approval.
 * Returns the number of admins notified.
 */
async function notifyAllSuperAdmins(message, link_url = null) {
  const { rows } = await pool.query(
    `SELECT id FROM users WHERE role = 'SUPER_ADMIN' AND is_active = true`
  );
  for (const u of rows) {
    await create(u.id, message, null, link_url);
  }
  return rows.length;
}

/**
 * Newest first. Pass the last id of a page as before_id to get the next one.
 */
async function findByUser(user_id, { unread_only = false, limit = 50, before_id = null } = {}) {
  let query = 'SELECT * FROM notifications WHERE user_id = $1';
  const params = [user_id];

  if (unread_only) {
    query += ' AND is_read = false';
  }

  if (before_id) {
    params.push(before_id);
    query += ` AND id < $${params.length}`;
  }

  params.push(limit);
  query += ` ORDER BY id DESC LIMIT $${params.length}`;

  const { rows } = await pool.query(query, params);
  return rows;
}

async function markRead(id, user_id) {
  await pool.query(
    'UPDATE notifications SET is_read = true WHERE id = $1 AND user_id = $2',
    [id, user_id]
  );
}

async function markAllRead(user_id) {
  await pool.query(
    'UPDATE notifications SET is_read = true WHERE user_id = $1 AND is_read = false',
    [user_id]
  );
}

async function countUnread(user_id) {
  const { rows } = await pool.query(
    'SELECT COUNT(*) AS count FROM notifications WHERE user_id = $1 AND is_read = false',
    [user_id]
  );
  return parseInt(rows[0].count, 10);
}

/**
 * The user handled a request: mark it read and log what they did. The request
 * itself keeps its text, so the history still shows everything received.
 */
async function resolveActionable(user_id, livraison_id, keywords, done_message) {
  const { rowCount } = await pool.query(
    `UPDATE notifications
     SET is_read = true
     WHERE user_id = $1
       AND livraison_id = $2
       AND message ILIKE ANY($3)`,
    [user_id, livraison_id, [].concat(keywords).map((k) => `%${k}%`)]
  );
  if (rowCount === 0) return;
  await pool.query(
    'INSERT INTO notifications (user_id, message, livraison_id, is_read) VALUES ($1, $2, $3, true)',
    [user_id, done_message, livraison_id]
  );
}

module.exports = { create, notifyAllSuperAdmins, findByUser, markRead, markAllRead, countUnread, resolveActionable };
