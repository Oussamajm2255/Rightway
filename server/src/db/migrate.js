/**
 * Idempotent startup migrations — safe to run on every deploy.
 * Uses ADD COLUMN IF NOT EXISTS so existing columns are never affected.
 */
const pool = require('./pool');

const migrations = [
  // Brute-force protection (H-5)
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER DEFAULT 0`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ`,

  // Salaire vs Commission: personnel remuneration type
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS remuneration_type VARCHAR(20) DEFAULT 'COMMISSION'`,
  `ALTER TABLE users DROP CONSTRAINT IF EXISTS users_remuneration_type_check`,
  `ALTER TABLE users ADD CONSTRAINT users_remuneration_type_check CHECK (remuneration_type IN ('COMMISSION', 'SALAIRE'))`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS salary_amount NUMERIC(10,3) DEFAULT 0`,

  // Role model overhaul: the old ADMIN role is split into
  //  - DIRECTEUR_COMMERCIAL: full access (the former ADMIN)
  //  - MAGASINIER: restricted warehouse role (personnel, salary/commission)
  // Existing ADMIN rows become DIRECTEUR_COMMERCIAL. The constraint is
  // widened (drop) BEFORE the backfill so the UPDATE validates, then a new
  // constraint with the final four roles is added. Idempotent on re-run.
  `ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check`,
  `UPDATE users SET role = 'DIRECTEUR_COMMERCIAL' WHERE role = 'ADMIN'`,
  `ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('SUPER_ADMIN', 'DIRECTEUR_COMMERCIAL', 'MAGASINIER', 'COMMERCIAL'))`,

  // Prelevement (expense management — SUPER_ADMIN only)
  `CREATE TABLE IF NOT EXISTS prelevement_categories (
    id            SERIAL PRIMARY KEY,
    name          VARCHAR(150) NOT NULL,
    parent_id     INTEGER REFERENCES prelevement_categories(id) ON DELETE CASCADE,
    created_at    TIMESTAMPTZ DEFAULT NOW(),
    updated_at    TIMESTAMPTZ DEFAULT NOW()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_prelevement_cat_root_name
    ON prelevement_categories (name) WHERE parent_id IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_prelevement_cat_child_name
    ON prelevement_categories (parent_id, name) WHERE parent_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS prelevements (
    id              SERIAL PRIMARY KEY,
    category_id     INTEGER NOT NULL REFERENCES prelevement_categories(id),
    amount          NUMERIC(12,2) NOT NULL CHECK(amount > 0),
    description     TEXT,
    reference       VARCHAR(100),
    declared_by     UUID NOT NULL REFERENCES users(id),
    declared_at     TIMESTAMPTZ DEFAULT NOW(),
    expense_date    DATE NOT NULL DEFAULT CURRENT_DATE,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    updated_at      TIMESTAMPTZ DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_prelevements_category ON prelevements(category_id)`,
  `CREATE INDEX IF NOT EXISTS idx_prelevements_date ON prelevements(expense_date DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_prelevements_declared_by ON prelevements(declared_by)`,

  // Prelevements status (for salary auto-generation)
  `ALTER TABLE prelevements ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT 'VALIDE'`,
  `ALTER TABLE prelevements DROP CONSTRAINT IF EXISTS prelevements_status_check`,
  `ALTER TABLE prelevements ADD CONSTRAINT prelevements_status_check CHECK (status IN ('VALIDE', 'EN_ATTENTE', 'REJETE'))`,

  // Recurring Prelevements (Charges Fixes)
  `CREATE TABLE IF NOT EXISTS recurring_prelevements (
    id              SERIAL PRIMARY KEY,
    category_id     INTEGER NOT NULL REFERENCES prelevement_categories(id),
    amount          NUMERIC(12,2) NOT NULL CHECK(amount > 0),
    description     TEXT,
    is_active       BOOLEAN DEFAULT true,
    generation_day  INTEGER DEFAULT 1 CHECK (generation_day BETWEEN 1 AND 28),
    created_by      UUID NOT NULL REFERENCES users(id),
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    updated_at      TIMESTAMPTZ DEFAULT NOW()
  )`,
  `ALTER TABLE recurring_prelevements ADD COLUMN IF NOT EXISTS generation_day INTEGER DEFAULT 1 CHECK (generation_day BETWEEN 1 AND 28)`,

  // Recurring Prelevements — dynamic cycle (WEEKLY / MONTHLY / YEARLY)
  // instead of a fixed monthly-only schedule.
  `ALTER TABLE recurring_prelevements ADD COLUMN IF NOT EXISTS frequency VARCHAR(20) DEFAULT 'MONTHLY'`,
  `ALTER TABLE recurring_prelevements DROP CONSTRAINT IF EXISTS recurring_prelevements_frequency_check`,
  `ALTER TABLE recurring_prelevements ADD CONSTRAINT recurring_prelevements_frequency_check CHECK (frequency IN ('WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY'))`,
  `ALTER TABLE recurring_prelevements ADD COLUMN IF NOT EXISTS generation_weekday INTEGER CHECK (generation_weekday BETWEEN 1 AND 7)`,
  `ALTER TABLE recurring_prelevements ADD COLUMN IF NOT EXISTS generation_month INTEGER CHECK (generation_month BETWEEN 1 AND 12)`,

  // Monthly charges can now fire on SEVERAL days per month (e.g. 7, 14,
  // 21 and 31). Days up to 31 are allowed; a day beyond the current
  // month's length fires on its last day instead (31 -> 30/28).
  `ALTER TABLE recurring_prelevements ADD COLUMN IF NOT EXISTS generation_days INTEGER[]`,
  `UPDATE recurring_prelevements
     SET generation_days = ARRAY[generation_day]
   WHERE generation_days IS NULL AND frequency = 'MONTHLY' AND generation_day IS NOT NULL`,
  // generation_day was capped at 28; days up to 31 are now legal since the
  // cron falls back to the month's last day when the month is shorter.
  `ALTER TABLE recurring_prelevements DROP CONSTRAINT IF EXISTS recurring_prelevements_generation_day_check`,
  `ALTER TABLE recurring_prelevements ADD CONSTRAINT recurring_prelevements_generation_day_check CHECK (generation_day BETWEEN 1 AND 31)`,

  // Prelevements attributable to a specific commercial (vehicle repair,
  // fuel bonus, salary, etc.) — nullable, so "no commercial" (a general
  // company charge) stays the default for every existing row.
  `ALTER TABLE prelevements ADD COLUMN IF NOT EXISTS commercial_id UUID REFERENCES users(id)`,
  `CREATE INDEX IF NOT EXISTS idx_prelevements_commercial ON prelevements(commercial_id)`,
  `ALTER TABLE recurring_prelevements ADD COLUMN IF NOT EXISTS commercial_id UUID REFERENCES users(id)`,

  // Global Settings
  `CREATE TABLE IF NOT EXISTS global_settings (
    id SERIAL PRIMARY KEY,
    salary_generation_day INTEGER DEFAULT 1 CHECK (salary_generation_day BETWEEN 1 AND 28),
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )`,
  `INSERT INTO global_settings (id, salary_generation_day) VALUES (1, 1) ON CONFLICT (id) DO NOTHING`,

  // Company-wide forced GPS tracking. When ON, the STE owner (SUPER_ADMIN)
  // tracks every commercial regardless of their personal in-app toggle —
  // backed by the signed consent the commercials gave to allow GPS use.
  `ALTER TABLE global_settings ADD COLUMN IF NOT EXISTS force_location_tracking BOOLEAN NOT NULL DEFAULT false`,

  // Livraison ecarts (discrepancy declarations)
  `CREATE TABLE IF NOT EXISTS livraison_ecarts (
    id            SERIAL PRIMARY KEY,
    livraison_id  UUID NOT NULL REFERENCES livraisons(id) ON DELETE CASCADE,
    amount        NUMERIC(12,3) NOT NULL CHECK(amount > 0),
    justification TEXT NOT NULL,
    declared_by   UUID NOT NULL REFERENCES users(id),
    declared_at   TIMESTAMPTZ DEFAULT NOW(),
    confirmed_by  UUID REFERENCES users(id),
    confirmed_at  TIMESTAMPTZ,
    payment_requested_by UUID REFERENCES users(id),
    payment_requested_at TIMESTAMPTZ,
    payment_confirmed_by UUID REFERENCES users(id),
    payment_confirmed_at TIMESTAMPTZ,
    status        VARCHAR(20) DEFAULT 'PENDING' CHECK(status IN ('PENDING','CONFIRMED','PAYMENT_REQUESTED','PAID')),
    created_at    TIMESTAMPTZ DEFAULT NOW(),
    updated_at    TIMESTAMPTZ DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ecarts_livraison ON livraison_ecarts(livraison_id)`,
  `CREATE INDEX IF NOT EXISTS idx_ecarts_status ON livraison_ecarts(status)`,

  // Livraison ecarts — payment workflow columns (idempotent)
  `ALTER TABLE livraison_ecarts ADD COLUMN IF NOT EXISTS payment_requested_by UUID REFERENCES users(id)`,
  `ALTER TABLE livraison_ecarts ADD COLUMN IF NOT EXISTS payment_requested_at TIMESTAMPTZ`,
  `ALTER TABLE livraison_ecarts ADD COLUMN IF NOT EXISTS payment_confirmed_by UUID REFERENCES users(id)`,
  `ALTER TABLE livraison_ecarts ADD COLUMN IF NOT EXISTS payment_confirmed_at TIMESTAMPTZ`,
  // Drop and recreate status CHECK constraint to include new values
  `ALTER TABLE livraison_ecarts DROP CONSTRAINT IF EXISTS livraison_ecarts_status_check`,
  `ALTER TABLE livraison_ecarts ADD CONSTRAINT livraison_ecarts_status_check CHECK (status IN ('PENDING','CONFIRMED','PAYMENT_REQUESTED','PAID'))`,

  // Livraison reopen (Cloture → EN_COURS with admin confirmation)
  `ALTER TABLE livraisons ADD COLUMN IF NOT EXISTS reopened_at TIMESTAMPTZ`,
  `CREATE TABLE IF NOT EXISTS livraison_reopen_log (
    id SERIAL PRIMARY KEY,
    livraison_id UUID NOT NULL REFERENCES livraisons(id) ON DELETE CASCADE,
    requested_by UUID NOT NULL REFERENCES users(id),
    confirmed_by UUID REFERENCES users(id),
    reason TEXT,
    requested_at TIMESTAMPTZ DEFAULT NOW(),
    confirmed_at TIMESTAMPTZ
  )`,
  `CREATE INDEX IF NOT EXISTS idx_reopen_log_livraison ON livraison_reopen_log(livraison_id)`,

  // Avance payment method (Task 4)
  `ALTER TABLE livraison_avances ADD COLUMN IF NOT EXISTS payment_method VARCHAR(20) DEFAULT 'ESPECES'`,

  // Return to creation (Task 5)
  `ALTER TABLE livraisons ADD COLUMN IF NOT EXISTS returned_to_creation_at TIMESTAMPTZ`,
  `ALTER TABLE livraisons ADD COLUMN IF NOT EXISTS return_reason TEXT`,
  `CREATE TABLE IF NOT EXISTS livraison_retour_creation_log (
    id SERIAL PRIMARY KEY,
    livraison_id UUID NOT NULL REFERENCES livraisons(id) ON DELETE CASCADE,
    requested_by UUID NOT NULL REFERENCES users(id),
    confirmed_by UUID REFERENCES users(id),
    reason TEXT,
    requested_at TIMESTAMPTZ DEFAULT NOW(),
    confirmed_at TIMESTAMPTZ
  )`,
  `CREATE INDEX IF NOT EXISTS idx_retour_creation_log_livraison ON livraison_retour_creation_log(livraison_id)`,

  // Hidden accounts: kept with their history, but never listed in the app
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT false`,

  // Back to EN_COURS from EN_RETOUR, to correct declared sales
  `CREATE TABLE IF NOT EXISTS livraison_retour_en_cours_log (
  id SERIAL PRIMARY KEY,
  livraison_id UUID NOT NULL REFERENCES livraisons(id) ON DELETE CASCADE,
  requested_by UUID NOT NULL REFERENCES users(id),
  confirmed_by UUID REFERENCES users(id),
  reason TEXT,
  requested_at TIMESTAMPTZ DEFAULT NOW(),
  confirmed_at TIMESTAMPTZ
)`,
  `CREATE INDEX IF NOT EXISTS idx_retour_en_cours_log_livraison ON livraison_retour_en_cours_log(livraison_id)`,

  // Password change tracking — records when the user last changed their
  // password.  Populated by PUT /api/auth/password, used for audit.
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS password_last_changed TIMESTAMPTZ`,

  // Native push (FCM) device tokens — for the Android app's tray notifications.
  // Separate from web push_subscriptions (which use VAPID p256dh/auth keys).
  `CREATE TABLE IF NOT EXISTS device_tokens (
    id SERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE,
    platform VARCHAR(20) DEFAULT 'android',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_device_tokens_user ON device_tokens(user_id)`,

  // Refresh tokens — long-lived tokens for "Rester connecté" (7 days, renewed on use).
  // Hashed with SHA-256; the raw token is only sent over HTTPS and never
  // stored server-side.  Rotation on each use with theft detection.
  `CREATE TABLE IF NOT EXISTS refresh_tokens (
    id SERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash VARCHAR(255) NOT NULL UNIQUE,
    device_name VARCHAR(100),
    device_id VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    last_used_at TIMESTAMPTZ DEFAULT NOW(),
    revoked BOOLEAN DEFAULT FALSE,
    replaced_by VARCHAR(255)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_refresh_tokens_hash ON refresh_tokens(token_hash)`,

  // Products added to a livraison on the road, once the Super Admin confirms
  `CREATE TABLE IF NOT EXISTS livraison_ajouts (
  id SERIAL PRIMARY KEY,
  livraison_id UUID NOT NULL REFERENCES livraisons(id) ON DELETE CASCADE,
  requested_by UUID NOT NULL REFERENCES users(id),
  reason TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'EN_ATTENTE' CHECK (status IN ('EN_ATTENTE', 'CONFIRME', 'REFUSE')),
  requested_at TIMESTAMPTZ DEFAULT NOW(),
  decided_by UUID REFERENCES users(id),
  decided_at TIMESTAMPTZ,
  decision_note TEXT
)`,
  `CREATE TABLE IF NOT EXISTS livraison_ajout_items (
  id SERIAL PRIMARY KEY,
  ajout_id INTEGER NOT NULL REFERENCES livraison_ajouts(id) ON DELETE CASCADE,
  product_id VARCHAR(20) NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0)
)`,
  `CREATE INDEX IF NOT EXISTS idx_livraison_ajouts_livraison ON livraison_ajouts(livraison_id)`,
  // Once approved by the Super Admin, an addition waits for the commercial (A_RECEVOIR)
  `ALTER TABLE livraison_ajouts
     ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES users(id),
     ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
     DROP CONSTRAINT IF EXISTS livraison_ajouts_status_check,
     ADD CONSTRAINT livraison_ajouts_status_check CHECK (status IN ('EN_ATTENTE', 'A_RECEVOIR', 'CONFIRME', 'REFUSE'))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_livraison_ajouts_open ON livraison_ajouts(livraison_id) WHERE status IN ('EN_ATTENTE', 'A_RECEVOIR')`,
  `DROP INDEX IF EXISTS idx_livraison_ajouts_pending`,
  `CREATE INDEX IF NOT EXISTS idx_livraison_ajout_items_ajout ON livraison_ajout_items(ajout_id)`,

  // Clients (stores), each identified by a printed barcode ticket
  `CREATE TABLE IF NOT EXISTS client_tickets (
    code VARCHAR(20) PRIMARY KEY,
    commercial_id UUID NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS clients (
    id SERIAL PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    address VARCHAR(255) NOT NULL,
    barcode VARCHAR(20) NOT NULL UNIQUE REFERENCES client_tickets(code),
    latitude NUMERIC(10, 7) NOT NULL,
    longitude NUMERIC(10, 7) NOT NULL,
    location_accuracy INTEGER,
    commercial_id UUID NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_clients_commercial ON clients(commercial_id)`,

  // Photos taken when registering the store, as JPEG files
  `CREATE TABLE IF NOT EXISTS client_photos (
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    kind VARCHAR(10) NOT NULL CHECK (kind IN ('outside', 'inside')),
    image BYTEA NOT NULL,
    PRIMARY KEY (client_id, kind)
  )`,

  // Visits: one row per ticket scan in a store. Registering a store is its first
  // visit, so stores registered before this table existed get theirs here.
  `CREATE TABLE IF NOT EXISTS client_visits (
    id SERIAL PRIMARY KEY,
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    commercial_id UUID NOT NULL REFERENCES users(id),
    latitude NUMERIC(10, 7) NOT NULL,
    longitude NUMERIC(10, 7) NOT NULL,
    location_accuracy INTEGER,
    distance_m INTEGER NOT NULL,
    is_first BOOLEAN NOT NULL DEFAULT false,
    visited_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_client_visits_client ON client_visits(client_id, visited_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_client_visits_date ON client_visits(visited_at DESC)`,
  `INSERT INTO client_visits (client_id, commercial_id, latitude, longitude, location_accuracy, distance_m, is_first, visited_at)
   SELECT c.id, c.commercial_id, c.latitude, c.longitude, c.location_accuracy, 0, true, c.created_at
   FROM clients c
   WHERE NOT EXISTS (SELECT 1 FROM client_visits v WHERE v.client_id = c.id)`,

  // Vehicles, with their positions copied from the GPS platform: everything it knew up to route_until.
  // place: name of a recent position, { area, street, region, latitude, longitude }
  `CREATE TABLE IF NOT EXISTS vehicles (
    id SERIAL PRIMARY KEY,
    tracker_id VARCHAR(40) NOT NULL UNIQUE,
    name VARCHAR(100) NOT NULL,
    driver_id UUID UNIQUE DEFERRABLE INITIALLY DEFERRED REFERENCES users(id) ON DELETE SET NULL,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    speed SMALLINT,
    heading SMALLINT,
    ignition BOOLEAN,
    recorded_at TIMESTAMPTZ,
    contact_at TIMESTAMPTZ,
    odometer_km INTEGER,
    place JSONB,
    route_until TIMESTAMPTZ NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS vehicle_positions (
    vehicle_id INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
    recorded_at TIMESTAMPTZ NOT NULL,
    latitude DOUBLE PRECISION NOT NULL,
    longitude DOUBLE PRECISION NOT NULL,
    speed SMALLINT NOT NULL,
    ignition BOOLEAN,
    PRIMARY KEY (vehicle_id, recorded_at)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_vehicle_positions_time ON vehicle_positions(recorded_at)`,
  `CREATE TABLE IF NOT EXISTS assistant_conversations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title VARCHAR(120) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS assistant_turns (
    id SERIAL PRIMARY KEY,
    conversation_id UUID NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
    question TEXT NOT NULL,
    answer TEXT NOT NULL DEFAULT '',
    steps JSONB NOT NULL DEFAULT '[]',
    model_messages JSONB NOT NULL DEFAULT '[]',
    status VARCHAR(10) NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'DONE', 'STOPPED', 'ERROR')),
    error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ
  )`,
  `CREATE TABLE IF NOT EXISTS assistant_usage (
    id SERIAL PRIMARY KEY,
    purpose VARCHAR(10) NOT NULL CHECK (purpose IN ('CHAT', 'WATCH')),
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cost_usd NUMERIC(12,6) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS assistant_alerts (
    id SERIAL PRIMARY KEY,
    topic VARCHAR(40) NOT NULL,
    subject VARCHAR(200) NOT NULL,
    level VARCHAR(10) NOT NULL CHECK (level IN ('INSIGHT', 'WARNING', 'URGENT')),
    title VARCHAR(120) NOT NULL,
    message TEXT NOT NULL,
    question TEXT NOT NULL,
    link_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    shown_at TIMESTAMPTZ,
    closed_at TIMESTAMPTZ
  )`,
  `CREATE TABLE IF NOT EXISTS assistant_mutes (
    topic VARCHAR(40) PRIMARY KEY,
    until TIMESTAMPTZ NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_assistant_conversations_user ON assistant_conversations(user_id, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_assistant_turns_conversation ON assistant_turns(conversation_id, id)`,
  `CREATE INDEX IF NOT EXISTS idx_assistant_usage_date ON assistant_usage(created_at)`,
  `ALTER TABLE global_settings
     ADD COLUMN IF NOT EXISTS assistant_language VARCHAR(2) NOT NULL DEFAULT 'fr',
     ADD COLUMN IF NOT EXISTS assistant_alerts VARCHAR(10) NOT NULL DEFAULT 'ALL',
     ADD COLUMN IF NOT EXISTS assistant_budget_usd NUMERIC(6,2) NOT NULL DEFAULT 10`,
];

async function runMigrations() {
  const client = await pool.connect();
  try {
    console.log('[migrate] Running startup migrations...');
    for (let i = 0; i < migrations.length; i++) {
      try {
        await client.query(migrations[i]);
        console.log(`[migrate] ✓ Migration ${i + 1}/${migrations.length} OK`);
      } catch (err) {
        console.error(`[migrate] ✗ Migration ${i + 1}/${migrations.length} FAILED:`, err.message);
      }
    }
    console.log('[migrate] Startup migrations complete');
  } finally {
    client.release();
  }

  // Auto-seed after migration (idempotent)
  try {
    await seedPrelevementCategories();
    console.log('[migrate] Categories seeded');
  } catch (err) {
    console.error('[migrate] Seed error:', err.message);
  }
}

/**
 * Seed 6 preset prelevement categories (flat — no children).
 * Idempotent: skips existing entries via WHERE NOT EXISTS.
 */
async function seedPrelevementCategories() {
  const categories = [
    'Transport & Déplacement',
    'Fournitures & Consommables',
    'Charges du personnel',
    'Services & Abonnements',
    'Impôts & Taxes',
    'Autres',
  ];

  const client = await pool.connect();
  try {
    for (const name of categories) {
      await client.query(
        `INSERT INTO prelevement_categories (name, parent_id)
         SELECT $1::VARCHAR(150), NULL
         WHERE NOT EXISTS (
           SELECT 1 FROM prelevement_categories
           WHERE name = $1 AND parent_id IS NULL
         )`,
        [name]
      );
    }
  } finally {
    client.release();
  }
}

module.exports = { runMigrations, seedPrelevementCategories };
