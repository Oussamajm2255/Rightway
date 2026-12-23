const pool = require('../db/pool');

/**
 * Why this commercial cannot use this ticket, or null when they can.
 */
async function ticketError(code, commercial_id) {
  const { rows: [ticket] } = await pool.query(
    `SELECT t.commercial_id, c.name AS client_name
     FROM client_tickets t LEFT JOIN clients c ON c.barcode = t.code
     WHERE t.code = $1`,
    [code]
  );
  if (!ticket) return { status: 404, error: 'Ticket inconnu. Vérifiez le code imprimé sous le code-barres.' };
  if (ticket.commercial_id !== commercial_id) {
    return { status: 403, error: 'Ce ticket appartient à un autre commercial. Utilisez un de vos tickets.' };
  }
  if (ticket.client_name) {
    return { status: 409, error: `Ce ticket est déjà attribué au magasin « ${ticket.client_name} ».` };
  }
  return null;
}

async function create({ name, address, barcode, latitude, longitude, location_accuracy, commercial_id }) {
  const refused = await ticketError(barcode, commercial_id);
  if (refused) return refused;

  // Two submissions of the same ticket at once: the second one inserts nothing
  const { rows: [client] } = await pool.query(
    `INSERT INTO clients (name, address, barcode, latitude, longitude, location_accuracy, commercial_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (barcode) DO NOTHING
     RETURNING *`,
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
              c.commercial_id, u.full_name AS commercial_name, c.created_at
       FROM clients c JOIN users u ON u.id = c.commercial_id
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
 */
async function remove(id) {
  const { rows: [client] } = await pool.query('DELETE FROM clients WHERE id = $1 RETURNING id, name, barcode', [id]);
  return client || null;
}

module.exports = { ticketError, create, findPage, remove };
