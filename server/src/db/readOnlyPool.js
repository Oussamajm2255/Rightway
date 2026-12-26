const { Pool } = require('pg');

// What the AI assistant reads goes through here: PostgreSQL itself refuses any change on these connections.
const readOnlyPool = new Pool({
  connectionString: process.env.DATABASE_URL,
  options: '-c default_transaction_read_only=on',
  max: 4,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 45_000, // also the time spent waiting for one of the four
  statement_timeout: 15_000,
  allowExitOnIdle: true,
});

readOnlyPool.on('error', (err) => console.error('[assistant] read-only database connection:', err.message));

module.exports = readOnlyPool;
