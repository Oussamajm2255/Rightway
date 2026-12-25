const pool = require('../db/pool');
const clientModel = require('./client');
const { distanceInMeters } = require('../utils/distance');

const ON_SITE_M = 200;

/**
 * Whether the scan was made at the store. Both GPS fixes can be off by their
 * accuracy, so only call it FAR when that cannot explain the distance.
 */
function presence(distance_m, visitAccuracy, storeAccuracy) {
  const margin = (visitAccuracy || 0) + (storeAccuracy || 0);
  if (distance_m > ON_SITE_M + margin) return 'FAR';
  return distance_m <= ON_SITE_M && margin <= ON_SITE_M ? 'ON_SITE' : 'UNSURE';
}

/**
 * Record a visit from a ticket scan. Scanning again within 30 minutes returns
 * the visit already recorded instead of counting a second one.
 */
async function record({ barcode, latitude, longitude, location_accuracy, commercial_id }) {
  const { refused, client: found } = await clientModel.findByTicket(barcode, commercial_id);
  if (refused) return refused;
  const notRegistered = { status: 404, error: 'Ce ticket n\'est pas encore attribué à un magasin.' };
  if (!found) return notRegistered;

  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    // Lock the store so that two simultaneous scans cannot both be counted
    const { rows: [store] } = await db.query('SELECT * FROM clients WHERE id = $1 FOR UPDATE', [found.id]);
    if (!store) { await db.query('ROLLBACK'); return notRegistered; }

    let { rows: [visit] } = await db.query(
      `SELECT * FROM client_visits
       WHERE client_id = $1 AND commercial_id = $2 AND visited_at > NOW() - INTERVAL '30 minutes'
       ORDER BY visited_at DESC LIMIT 1`,
      [store.id, commercial_id]
    );
    const repeated = Boolean(visit);
    if (!repeated) {
      ({ rows: [visit] } = await db.query(
        `INSERT INTO client_visits (client_id, commercial_id, latitude, longitude, location_accuracy, distance_m)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [store.id, commercial_id, latitude, longitude, location_accuracy ?? null,
          distanceInMeters(store, { latitude, longitude })]
      ));
    }
    await db.query('COMMIT');

    visit.presence = presence(visit.distance_m, visit.location_accuracy, store.location_accuracy);
    return { visit, client: found, repeated };
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }
}

/** The visits of one day in Tunisia, latest first. */
async function findDay({ date, commercial_id, limit, offset }) {
  const params = [date];
  let where = `WHERE v.visited_at >= $1::date::timestamp AT TIME ZONE 'Africa/Tunis'
                 AND v.visited_at < ($1::date + 1)::timestamp AT TIME ZONE 'Africa/Tunis'`;
  if (commercial_id) {
    params.push(commercial_id);
    where += ` AND v.commercial_id = $${params.length}`;
  }

  const [{ rows }, { rows: [{ total }] }] = await Promise.all([
    pool.query(
      `SELECT v.id, v.visited_at, v.latitude, v.longitude, v.location_accuracy, v.distance_m, v.is_first,
              v.commercial_id, u.full_name AS commercial_name,
              c.name AS client_name, c.address AS client_address, c.location_accuracy AS store_accuracy
       FROM client_visits v
       JOIN clients c ON c.id = v.client_id
       JOIN users u ON u.id = v.commercial_id
       ${where}
       ORDER BY v.visited_at DESC, v.id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    ),
    pool.query(`SELECT COUNT(*)::int AS total FROM client_visits v ${where}`, params),
  ]);

  const visits = rows.map(({ store_accuracy, ...visit }) => ({
    ...visit,
    presence: presence(visit.distance_m, visit.location_accuracy, store_accuracy),
  }));
  return { visits, total };
}

/** Where and when tickets were scanned on one day in Tunisia, with the store's own position. */
async function findPositionsOfDay(date) {
  const { rows } = await pool.query(
    `SELECT v.visited_at, c.name AS client_name, u.full_name AS commercial_name,
            c.latitude::float8 AS latitude, c.longitude::float8 AS longitude
     FROM client_visits v
     JOIN clients c ON c.id = v.client_id
     JOIN users u ON u.id = v.commercial_id
     WHERE v.visited_at >= $1::date::timestamp AT TIME ZONE 'Africa/Tunis'
       AND v.visited_at < ($1::date + 1)::timestamp AT TIME ZONE 'Africa/Tunis'
     ORDER BY v.visited_at`,
    [date]
  );
  return rows;
}

module.exports = { record, findDay, findPositionsOfDay };
