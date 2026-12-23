const pool = require('../db/pool');

/**
 * The store this commercial's ticket is stuck in (client: null while unused),
 * or why they cannot use the ticket (refused).
 */
async function findByTicket(code, commercial_id) {
  const { rows: [ticket] } = await pool.query(
    `SELECT t.commercial_id, c.id, c.name, c.address
     FROM client_tickets t LEFT JOIN clients c ON c.barcode = t.code
     WHERE t.code = $1`,
    [code]
  );
  if (!ticket) {
    return { refused: { status: 404, error: 'Ticket inconnu. Vérifiez le code imprimé sous le code-barres.' } };
  }
  if (ticket.commercial_id !== commercial_id) {
    return { refused: { status: 403, error: 'Ce ticket appartient à un autre commercial.' } };
  }
  return { client: ticket.id ? { id: ticket.id, name: ticket.name, address: ticket.address } : null };
}

/**
 * Why this commercial cannot register a store with this ticket, or null when they can.
 */
async function ticketError(code, commercial_id) {
  const { refused, client } = await findByTicket(code, commercial_id);
  if (refused) return refused;
  if (client) return { status: 409, error: `Ce ticket est déjà attribué au magasin « ${client.name} ».` };
  return null;
}

async function create({ name, address, barcode, latitude, longitude, location_accuracy, commercial_id }) {
  const refused = await ticketError(barcode, commercial_id);
  if (refused) return refused;

  // Two submissions of the same ticket at once: the second one inserts nothing
  const { rows: [client] } = await pool.query(
    `WITH new_client AS (
       INSERT INTO clients (name, address, barcode, latitude, longitude, location_accuracy, commercial_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (barcode) DO NOTHING
       RETURNING *
     ), first_visit AS (
       INSERT INTO client_visits (client_id, commercial_id, latitude, longitude, location_accuracy, distance_m, is_first, visited_at)
       SELECT id, commercial_id, latitude, longitude, location_accuracy, 0, true, created_at FROM new_client
     )
     SELECT * FROM new_client`,
    [name, address, barcode, latitude, longitude, location_accuracy ?? null, commercial_id]
  );
  return client ? { client } : ticketError(barcode, commercial_id);
}

async function findPage({ commercial_id, search, limit, offset }) {
  const conditions = [];
  const params = [];
  if (commercial_id) {
    params.push(commercial_id);
    conditions.push(`c.commercial_id = $${params.length}`);
  }
  if (search) {
    params.push(`%${search}%`);
    conditions.push(`(c.name ILIKE $${params.length} OR c.address ILIKE $${params.length} OR c.barcode ILIKE $${params.length})`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const [{ rows }, { rows: [{ total }] }] = await Promise.all([
    pool.query(
      `SELECT c.id, c.name, c.address, c.barcode, c.latitude, c.longitude, c.location_accuracy,
              c.commercial_id, u.full_name AS commercial_name, c.created_at,
              v.visit_count, v.last_visit_at
       FROM clients c
       JOIN users u ON u.id = c.commercial_id
       CROSS JOIN LATERAL (
         SELECT COUNT(*)::int AS visit_count, MAX(visited_at) AS last_visit_at
         FROM client_visits WHERE client_id = c.id
       ) v
       ${where}
       ORDER BY c.created_at DESC, c.id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    ),
    pool.query(`SELECT COUNT(*)::int AS total FROM clients c ${where}`, params),
  ]);
  return { clients: rows, total };
}

/**
 * The ticket stays in client_tickets with the same owner, so its commercial can use it again.
 * The store's visits are deleted with it.
 */
async function remove(id) {
  const { rows: [client] } = await pool.query('DELETE FROM clients WHERE id = $1 RETURNING id, name, barcode', [id]);
  return client || null;
}

module.exports = { findByTicket, ticketError, create, findPage, remove };
