/**
 * Load printed client tickets from liste_codes.csv (code;numero_commercial;commercial).
 * Dry run by default: node scripts/import_tickets.js <csv> [--apply]
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const pool = require('../src/db/pool');

async function main() {
  const [file] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const apply = process.argv.includes('--apply');
  if (!file) throw new Error('Usage: node scripts/import_tickets.js <csv> [--apply]');

  const lines = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean).slice(1);
  const tickets = lines.map((line) => {
    const [code, , commercial] = line.split(';');
    if (!/^EL\d{6}$/.test(code) || !commercial) throw new Error(`Bad line: ${line}`);
    return { code, commercial };
  });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const owners = {};
    for (const name of new Set(tickets.map((t) => t.commercial))) {
      const { rows } = await client.query(
        `SELECT id, full_name, vehicle_plate FROM users
         WHERE LOWER(TRIM(full_name)) = LOWER($1) AND role = 'COMMERCIAL' AND is_active = true AND is_hidden = false`,
        [name]
      );
      if (rows.length !== 1) throw new Error(`${name}: ${rows.length} active commercials match, expected 1`);
      owners[name] = rows[0];
      const count = tickets.filter((t) => t.commercial === name).length;
      console.log(`${name} -> ${rows[0].full_name} (${rows[0].vehicle_plate || 'no plate'}): ${count} tickets`);
    }

    const codes = tickets.map((t) => t.code);
    const ownerIds = tickets.map((t) => owners[t.commercial].id);
    const { rowCount } = await client.query(
      `INSERT INTO client_tickets (code, commercial_id)
       SELECT * FROM UNNEST($1::varchar[], $2::uuid[])
       ON CONFLICT (code) DO NOTHING`,
      [codes, ownerIds]
    );
    const { rows: conflicts } = await client.query(
      `SELECT t.code FROM client_tickets t
       JOIN UNNEST($1::varchar[], $2::uuid[]) AS f(code, commercial_id) ON f.code = t.code
       WHERE t.commercial_id <> f.commercial_id`,
      [codes, ownerIds]
    );
    if (conflicts.length) throw new Error(`Already owned by someone else: ${conflicts.map((c) => c.code).join(', ')}`);

    console.log(`${rowCount} new tickets, ${tickets.length - rowCount} already loaded`);
    await client.query(apply ? 'COMMIT' : 'ROLLBACK');
    console.log(apply ? 'Saved.' : 'Dry run, nothing saved. Add --apply to save.');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => { console.error(err.message); process.exitCode = 1; });
