const pool = require('../db/pool');
const { distanceInMeters } = require('../utils/distance');

const STILL_KMH = 5; // as the platform's list of cars; its day reports count 6 km/h as still too
const KEEP_DAYS = 90;
const COPY_DAYS = 30; // of the platform's history, for a new vehicle

/** Vehicles as named on the GPS platform; the driver is chosen in Right Way. */
async function saveVehicles(vehicles) {
  await pool.query(
    `INSERT INTO vehicles (tracker_id, name, route_until)
     SELECT *, NOW() - make_interval(days => $3) FROM UNNEST($1::varchar[], $2::varchar[])
     ON CONFLICT (tracker_id) DO UPDATE SET name = EXCLUDED.name`,
    [vehicles.map((v) => v.tracker_id), vehicles.map((v) => v.name), COPY_DAYS]
  );
}

/**
 * Last position of each vehicle. Moving cars send one every few seconds: a last one older than
 * 5 minutes from a tracker that still checks in is a parked car, whatever its speed was.
 */
async function savePositions(positions) {
  for (const p of positions) {
    await pool.query(
      `UPDATE vehicles SET recorded_at = $2::timestamptz, contact_at = $3::timestamptz, latitude = $4, longitude = $5,
         speed = CASE WHEN $3::timestamptz - $2::timestamptz > INTERVAL '5 minutes' THEN 0 ELSE $6::smallint END,
         heading = $7, ignition = $8, odometer_km = $9
       WHERE tracker_id = $1`,
      [p.tracker_id, p.recorded_at, p.contact_at, p.latitude, p.longitude, p.speed, p.heading, p.ignition, p.odometer_km]
    );
  }
}

/**
 * The vehicle whose route is the furthest behind its last position, with the period to copy: a day at most.
 * One hour is read again, for the positions a tracker kept while it had no network.
 */
async function nextMissingRoute() {
  const { rows } = await pool.query(
    `SELECT id, tracker_id, route_until - INTERVAL '1 hour' AS from,
            LEAST(route_until + INTERVAL '1 day', NOW()) AS until,
            LEAST(route_until + INTERVAL '1 day', recorded_at) AS route_until
     FROM vehicles WHERE recorded_at > route_until ORDER BY route_until LIMIT 1`
  );
  return rows[0] || null;
}

async function saveRoute({ id, route_until }, positions) {
  await pool.query(
    `INSERT INTO vehicle_positions (vehicle_id, recorded_at, latitude, longitude, speed, ignition)
     SELECT $1, * FROM UNNEST($2::timestamptz[], $3::float8[], $4::float8[], $5::smallint[], $6::boolean[])
     ON CONFLICT DO NOTHING`,
    [id, ...['recorded_at', 'latitude', 'longitude', 'speed', 'ignition'].map((key) => positions.map((p) => p[key]))]
  );
  await pool.query('UPDATE vehicles SET route_until = $2 WHERE id = $1', [id, route_until]);
}

/** The vehicle that moved the furthest since its place was named, once further than `meters`. */
async function nextWithoutPlace(meters) {
  const { rows } = await pool.query('SELECT id, latitude, longitude, place FROM vehicles WHERE latitude IS NOT NULL');
  const [next] = rows
    .map((v) => ({ ...v, moved: v.place ? distanceInMeters(v.place, v) : Infinity }))
    .sort((a, b) => b.moved - a.moved);
  return next && next.moved > meters ? next : null;
}

async function savePlace({ id, latitude, longitude }, place) {
  await pool.query('UPDATE vehicles SET place = $2 WHERE id = $1', [id, { ...place, latitude, longitude }]);
}

/** still_since: first position after the last one on the move, null while driving. */
async function findAll() {
  const { rows } = await pool.query(
    `SELECT v.id, v.name, v.latitude, v.longitude, v.speed, v.heading, v.ignition, v.odometer_km, v.place,
            v.recorded_at, v.contact_at, v.route_until, v.driver_id, u.full_name AS driver_name, u.phone AS driver_phone,
            CASE WHEN v.speed <= $1 THEN COALESCE((
              SELECT MIN(p.recorded_at) FROM vehicle_positions p
              WHERE p.vehicle_id = v.id AND p.recorded_at > COALESCE((
                SELECT MAX(m.recorded_at) FROM vehicle_positions m WHERE m.vehicle_id = v.id AND m.speed > $1
              ), '-infinity')
            ), v.recorded_at) END AS still_since
     FROM vehicles v
     LEFT JOIN users u ON u.id = v.driver_id
     ORDER BY v.name`,
    [STILL_KMH]
  );
  return rows;
}

/**
 * One day in Tunisia by vehicle id: { before, positions, ends }. `before` is where the car already was when the
 * day began; `ends` is the last news of it when nothing is known after that day, null once the day is over.
 */
async function findDay(date, vehicleId = null) {
  const { rows } = await pool.query(
    `WITH day AS (
       SELECT $1::date::timestamp AT TIME ZONE 'Africa/Tunis' AS starts,
              ($1::date + 1)::timestamp AT TIME ZONE 'Africa/Tunis' AS ends
     ), known AS (
       SELECT v.id, day.starts, day.ends AS day_ends, LEAST(day.ends, COALESCE((
         SELECT MIN(recorded_at) FROM vehicle_positions WHERE vehicle_id = v.id AND recorded_at >= day.ends
       ), v.contact_at)) AS ends
       FROM vehicles v, day
       WHERE $2::int IS NULL OR v.id = $2
     )
     SELECT k.id, CASE WHEN k.ends < k.day_ends THEN k.ends END AS ends, p.recorded_at < k.starts AS is_before,
            GREATEST(p.recorded_at, k.starts) AS recorded_at, p.latitude, p.longitude, p.speed, p.ignition
     FROM known k
     CROSS JOIN LATERAL (
       (SELECT * FROM vehicle_positions WHERE vehicle_id = k.id AND recorded_at < k.starts ORDER BY recorded_at DESC LIMIT 1)
       UNION ALL
       (SELECT * FROM vehicle_positions WHERE vehicle_id = k.id AND recorded_at >= k.starts AND recorded_at < k.day_ends)
     ) p
     WHERE k.ends > k.starts
     ORDER BY k.id, p.recorded_at`,
    [date, vehicleId]
  );
  const days = new Map();
  for (const { id, ends, is_before, ...position } of rows) {
    if (!days.has(id)) days.set(id, { before: null, positions: [], ends });
    if (is_before) days.get(id).before = position;
    else days.get(id).positions.push(position);
  }
  return days;
}

/** A driver has one vehicle at a time: giving them this one frees the other. */
async function setDriver(id, driver_id) {
  const { rows } = await pool.query(
    `WITH freed AS (
       UPDATE vehicles SET driver_id = NULL WHERE driver_id = $2 AND id <> $1
     )
     UPDATE vehicles SET driver_id = $2 WHERE id = $1 RETURNING id`,
    [id, driver_id]
  );
  return rows.length > 0;
}

async function deleteOldPositions() {
  const { rowCount } = await pool.query(
    'DELETE FROM vehicle_positions WHERE recorded_at < NOW() - make_interval(days => $1)',
    [KEEP_DAYS]
  );
  return rowCount;
}

module.exports = {
  saveVehicles, savePositions, nextMissingRoute, saveRoute, nextWithoutPlace, savePlace, findAll, findDay, setDriver, deleteOldPositions,
};
