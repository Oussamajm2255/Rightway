-- ============================================================
-- Right Way — Database Schema
-- STE RIGHT WAY FOR TRADING | MF: 1826056/P/N/M/000
-- ============================================================

-- Extension for UUID generation
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================
-- USERS
-- ============================================================
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name VARCHAR(100) NOT NULL,
  email VARCHAR(100) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role VARCHAR(20) NOT NULL CHECK (role IN ('SUPER_ADMIN', 'DIRECTEUR_COMMERCIAL', 'MAGASINIER', 'COMMERCIAL')),
  phone VARCHAR(20),
  vehicle_name VARCHAR(100),
  vehicle_plate VARCHAR(30),
  is_active BOOLEAN DEFAULT true,
  remuneration_type VARCHAR(20) DEFAULT 'COMMISSION' CHECK (remuneration_type IN ('COMMISSION', 'SALAIRE')),
  salary_amount NUMERIC(10,3) DEFAULT 0,
  failed_login_attempts INTEGER DEFAULT 0,
  locked_until TIMESTAMPTZ,
  password_last_changed TIMESTAMPTZ,
  last_login_at TIMESTAMPTZ,
  is_hidden BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS global_settings (
  id SERIAL PRIMARY KEY,
  salary_generation_day INTEGER DEFAULT 1 CHECK (salary_generation_day BETWEEN 1 AND 28),
  force_location_tracking BOOLEAN NOT NULL DEFAULT false,
  assistant_language VARCHAR(2) NOT NULL DEFAULT 'fr',
  assistant_alerts VARCHAR(10) NOT NULL DEFAULT 'ALL',
  assistant_budget_usd NUMERIC(6,2) NOT NULL DEFAULT 10,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- PRODUCTS
-- ============================================================
CREATE TABLE IF NOT EXISTS products (
  id VARCHAR(20) PRIMARY KEY,
  barcode VARCHAR(20) UNIQUE NOT NULL,
  name VARCHAR(100) NOT NULL,
  category VARCHAR(50),
  purchase_price NUMERIC(10,3) NOT NULL,
  selling_price_ttc NUMERIC(10,3) NOT NULL,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- DEPOT STOCK
-- Last line of defense: CHECK (quantity >= 0)
-- ============================================================
CREATE TABLE IF NOT EXISTS depot_stock (
  id SERIAL PRIMARY KEY,
  product_id VARCHAR(20) REFERENCES products(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  last_updated TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (product_id)
);

-- ============================================================
-- LIVRAISONS
-- ============================================================
CREATE TABLE IF NOT EXISTS livraisons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference VARCHAR(30) UNIQUE NOT NULL,
  commercial_id UUID REFERENCES users(id),
  admin_id UUID REFERENCES users(id),
  status VARCHAR(30) NOT NULL DEFAULT 'EN_ATTENTE_COMMERCIAL'
    CHECK (status IN (
      'EN_ATTENTE_COMMERCIAL',
      'CONFIRME',
      'EN_COURS',
      'EN_RETOUR',
      'EN_ATTENTE_ANNULATION',
      'ANNULE',
      'CLOTURE'
    )),
  confirmed_by_admin_at TIMESTAMPTZ,
  confirmed_by_commercial_at TIMESTAMPTZ,
  end_declared_at TIMESTAMPTZ,
  retour_confirmed_by_admin_at TIMESTAMPTZ,
  retour_confirmed_by_commercial_at TIMESTAMPTZ,
  annulation_requested_at TIMESTAMPTZ,
  annulation_confirmed_by_admin_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  reopened_at TIMESTAMPTZ,
  returned_to_creation_at TIMESTAMPTZ,
  return_reason TEXT,
  is_archived BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- LIVRAISON ITEMS
-- ============================================================
CREATE TABLE IF NOT EXISTS livraison_items (
  id SERIAL PRIMARY KEY,
  livraison_id UUID REFERENCES livraisons(id) ON DELETE CASCADE,
  product_id VARCHAR(20) REFERENCES products(id),
  qte_chargee INTEGER NOT NULL,
  qte_vendue INTEGER NOT NULL DEFAULT 0,
  prix_ttc NUMERIC(10,3) NOT NULL
);

-- ============================================================
-- LIVRAISON SALES LOG (real-time tracking)
-- ============================================================
CREATE TABLE IF NOT EXISTS livraison_sales_log (
  id SERIAL PRIMARY KEY,
  livraison_id UUID REFERENCES livraisons(id) ON DELETE CASCADE,
  product_id VARCHAR(20) REFERENCES products(id),
  delta INTEGER NOT NULL,
  logged_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- STOCK MOVEMENTS (audit trail)
-- ============================================================
CREATE TABLE IF NOT EXISTS stock_movements (
  id SERIAL PRIMARY KEY,
  product_id VARCHAR(20) REFERENCES products(id),
  type VARCHAR(20) NOT NULL CHECK (type IN ('SORTIE', 'RETOUR', 'AJUSTEMENT')),
  quantity INTEGER NOT NULL,
  livraison_id UUID REFERENCES livraisons(id),
  movement_date DATE,
  invoice_number VARCHAR(100),
  company_name VARCHAR(150),
  -- Snapshot of products.purchase_price at the moment of the movement.
  -- Frozen so the recorded purchase cost never drifts when a product's
  -- price is later edited. Used for the "Prix total" journal column.
  unit_price NUMERIC(10,3),
  reason TEXT,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- LIVRAISON AVANCES (advance payments during delivery)
-- ============================================================
CREATE TABLE IF NOT EXISTS livraison_avances (
  id SERIAL PRIMARY KEY,
  livraison_id UUID REFERENCES livraisons(id) ON DELETE CASCADE,
  amount NUMERIC(10,3) NOT NULL CHECK (amount > 0),
  payment_method VARCHAR(20) NOT NULL DEFAULT 'ESPECES'
    CHECK (payment_method IN ('WAFA_CASH', 'IZI_CASH', 'VERSEMENT', 'ESPECES')),
  image_base64 TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'EN_ATTENTE'
    CHECK (status IN ('EN_ATTENTE', 'ACCEPTE', 'REFUSE')),
  commercial_id UUID REFERENCES users(id),
  admin_id UUID REFERENCES users(id),
  admin_note TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  confirmed_at TIMESTAMPTZ
);

-- ============================================================
-- NOTIFICATIONS
-- ============================================================
CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  livraison_id UUID REFERENCES livraisons(id) ON DELETE SET NULL,
  -- Optional in-app deep link (e.g. '/prelevements') when the notification
  -- isn't tied to a livraison. Tapping the notification navigates here.
  link_url TEXT,
  is_read BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- INDEXES
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);
CREATE INDEX IF NOT EXISTS idx_depot_stock_product ON depot_stock(product_id);
CREATE INDEX IF NOT EXISTS idx_livraisons_status ON livraisons(status);
CREATE INDEX IF NOT EXISTS idx_livraisons_commercial ON livraisons(commercial_id);
CREATE INDEX IF NOT EXISTS idx_livraisons_admin ON livraisons(admin_id);
CREATE INDEX IF NOT EXISTS idx_livraison_items_livraison ON livraison_items(livraison_id);
CREATE INDEX IF NOT EXISTS idx_livraison_items_product ON livraison_items(livraison_id, product_id);
CREATE INDEX IF NOT EXISTS idx_livraison_sales_log_livraison ON livraison_sales_log(livraison_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON stock_movements(product_id);
CREATE INDEX IF NOT EXISTS idx_livraison_avances_livraison ON livraison_avances(livraison_id);
CREATE INDEX IF NOT EXISTS idx_livraison_avances_status ON livraison_avances(livraison_id, status);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(user_id, is_read) WHERE is_read = false;
-- Performance indexes for dashboard queries
CREATE INDEX IF NOT EXISTS idx_livraisons_closed_at ON livraisons(closed_at DESC) WHERE status = 'CLOTURE' AND is_archived = false;
CREATE INDEX IF NOT EXISTS idx_stock_movements_created_at ON stock_movements(created_at DESC);

-- ============================================================
-- PRELEVEMENT (Expense Management — SUPER_ADMIN only)
-- ============================================================

CREATE TABLE IF NOT EXISTS prelevement_categories (
  id            SERIAL PRIMARY KEY,
  name          VARCHAR(150) NOT NULL,
  parent_id     INTEGER REFERENCES prelevement_categories(id) ON DELETE CASCADE,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);

-- Partial unique indexes: enforce (name, COALESCE(parent_id, 0)) uniqueness
CREATE UNIQUE INDEX IF NOT EXISTS idx_prelevement_cat_root_name
  ON prelevement_categories (name) WHERE parent_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_prelevement_cat_child_name
  ON prelevement_categories (parent_id, name) WHERE parent_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS prelevements (
  id              SERIAL PRIMARY KEY,
  category_id     INTEGER NOT NULL REFERENCES prelevement_categories(id),
  amount          NUMERIC(12,2) NOT NULL CHECK(amount > 0),
  description     TEXT,
  reference       VARCHAR(100),
  status          VARCHAR(20) DEFAULT 'VALIDE' CHECK (status IN ('VALIDE', 'EN_ATTENTE', 'REJETE')),
  declared_by     UUID NOT NULL REFERENCES users(id),
  declared_at     TIMESTAMPTZ DEFAULT NOW(),
  expense_date    DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_prelevements_category ON prelevements(category_id);
CREATE INDEX IF NOT EXISTS idx_prelevements_date ON prelevements(expense_date DESC);
CREATE INDEX IF NOT EXISTS idx_prelevements_declared_by ON prelevements(declared_by);

-- ============================================================
-- LIVRAISON ECARTS (discrepancy declarations)
-- ============================================================
CREATE TABLE IF NOT EXISTS livraison_ecarts (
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
);

CREATE INDEX IF NOT EXISTS idx_ecarts_livraison ON livraison_ecarts(livraison_id);
CREATE INDEX IF NOT EXISTS idx_ecarts_status ON livraison_ecarts(status);

-- ============================================================
-- LIVRAISON REOPEN LOG (audit trail for reopening closed livraisons)
-- ============================================================
CREATE TABLE IF NOT EXISTS livraison_reopen_log (
  id SERIAL PRIMARY KEY,
  livraison_id UUID NOT NULL REFERENCES livraisons(id) ON DELETE CASCADE,
  requested_by UUID NOT NULL REFERENCES users(id),
  confirmed_by UUID REFERENCES users(id),
  reason TEXT,
  requested_at TIMESTAMPTZ DEFAULT NOW(),
  confirmed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_reopen_log_livraison ON livraison_reopen_log(livraison_id);

-- ============================================================
-- LIVRAISON RETOUR CREATION LOG (audit trail for return-to-creation)
-- ============================================================
CREATE TABLE IF NOT EXISTS livraison_retour_creation_log (
  id SERIAL PRIMARY KEY,
  livraison_id UUID NOT NULL REFERENCES livraisons(id) ON DELETE CASCADE,
  requested_by UUID NOT NULL REFERENCES users(id),
  confirmed_by UUID REFERENCES users(id),
  reason TEXT,
  requested_at TIMESTAMPTZ DEFAULT NOW(),
  confirmed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_retour_creation_log_livraison ON livraison_retour_creation_log(livraison_id);

-- ============================================================
-- LIVRAISON RETOUR EN COURS LOG (EN_RETOUR back to EN_COURS to correct sales)
-- ============================================================
CREATE TABLE IF NOT EXISTS livraison_retour_en_cours_log (
  id SERIAL PRIMARY KEY,
  livraison_id UUID NOT NULL REFERENCES livraisons(id) ON DELETE CASCADE,
  requested_by UUID NOT NULL REFERENCES users(id),
  confirmed_by UUID REFERENCES users(id),
  reason TEXT,
  requested_at TIMESTAMPTZ DEFAULT NOW(),
  confirmed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_retour_en_cours_log_livraison ON livraison_retour_en_cours_log(livraison_id);

-- ============================================================
-- PRODUCTS ADDED TO A LIVRAISON ON THE ROAD
-- Super Admin approves (A_RECEVOIR), then the commercial confirms (CONFIRME)
-- ============================================================
CREATE TABLE IF NOT EXISTS livraison_ajouts (
  id SERIAL PRIMARY KEY,
  livraison_id UUID NOT NULL REFERENCES livraisons(id) ON DELETE CASCADE,
  requested_by UUID NOT NULL REFERENCES users(id),
  reason TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'EN_ATTENTE' CHECK (status IN ('EN_ATTENTE', 'A_RECEVOIR', 'CONFIRME', 'REFUSE')),
  requested_at TIMESTAMPTZ DEFAULT NOW(),
  approved_by UUID REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  decided_by UUID REFERENCES users(id),
  decided_at TIMESTAMPTZ,
  decision_note TEXT
);

CREATE TABLE IF NOT EXISTS livraison_ajout_items (
  id SERIAL PRIMARY KEY,
  ajout_id INTEGER NOT NULL REFERENCES livraison_ajouts(id) ON DELETE CASCADE,
  product_id VARCHAR(20) NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0)
);

CREATE INDEX IF NOT EXISTS idx_livraison_ajouts_livraison ON livraison_ajouts(livraison_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_livraison_ajouts_open ON livraison_ajouts(livraison_id) WHERE status IN ('EN_ATTENTE', 'A_RECEVOIR');
CREATE INDEX IF NOT EXISTS idx_livraison_ajout_items_ajout ON livraison_ajout_items(ajout_id);

-- ============================================================
-- CLIENTS (stores), each identified by a printed barcode ticket
-- ============================================================
CREATE TABLE IF NOT EXISTS client_tickets (
  code VARCHAR(20) PRIMARY KEY,
  commercial_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS clients (
  id SERIAL PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  address VARCHAR(255) NOT NULL,
  barcode VARCHAR(20) NOT NULL UNIQUE REFERENCES client_tickets(code),
  latitude NUMERIC(10, 7) NOT NULL,
  longitude NUMERIC(10, 7) NOT NULL,
  location_accuracy INTEGER,
  commercial_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_clients_commercial ON clients(commercial_id);

-- Photos taken when registering the store, as JPEG files
CREATE TABLE IF NOT EXISTS client_photos (
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  kind VARCHAR(10) NOT NULL CHECK (kind IN ('outside', 'inside')),
  image BYTEA NOT NULL,
  PRIMARY KEY (client_id, kind)
);

-- One row per ticket scan in a store; is_first is the registration itself
CREATE TABLE IF NOT EXISTS client_visits (
  id SERIAL PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  commercial_id UUID NOT NULL REFERENCES users(id),
  latitude NUMERIC(10, 7) NOT NULL,
  longitude NUMERIC(10, 7) NOT NULL,
  location_accuracy INTEGER,
  distance_m INTEGER NOT NULL,
  is_first BOOLEAN NOT NULL DEFAULT false,
  visited_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_client_visits_client ON client_visits(client_id, visited_at DESC);
CREATE INDEX IF NOT EXISTS idx_client_visits_date ON client_visits(visited_at DESC);

-- ============================================================
-- COMMERCIAL LOCATIONS (real-time GPS tracking)
-- ============================================================
CREATE TABLE IF NOT EXISTS commercial_locations (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE UNIQUE,
  latitude NUMERIC(10, 7) NOT NULL,
  longitude NUMERIC(10, 7) NOT NULL,
  location_name VARCHAR(255) NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_commercial_locations_user ON commercial_locations(user_id);

-- ============================================================
-- PUSH NOTIFICATION SUBSCRIPTIONS
-- ============================================================
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, endpoint)
);

CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id);

-- ============================================================
-- VEHICLES (positions copied from the GPS platform)
-- ============================================================
CREATE TABLE IF NOT EXISTS vehicles (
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
);

-- route_until: vehicle_positions holds everything the platform knew up to then
-- place: name of a recent position, { area, street, region, latitude, longitude }
CREATE TABLE IF NOT EXISTS vehicle_positions (
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  recorded_at TIMESTAMPTZ NOT NULL,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  speed SMALLINT NOT NULL,
  ignition BOOLEAN,
  PRIMARY KEY (vehicle_id, recorded_at)
);

CREATE INDEX IF NOT EXISTS idx_vehicle_positions_time ON vehicle_positions(recorded_at);

-- AI assistant of the Super Admin: conversations, what it costs, and its flash messages
CREATE TABLE IF NOT EXISTS assistant_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(120) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS assistant_turns (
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
);
CREATE TABLE IF NOT EXISTS assistant_usage (
  id SERIAL PRIMARY KEY,
  purpose VARCHAR(10) NOT NULL CHECK (purpose IN ('CHAT', 'WATCH')),
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cost_usd NUMERIC(12,6) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS assistant_alerts (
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
);
CREATE TABLE IF NOT EXISTS assistant_mutes (
  topic VARCHAR(40) PRIMARY KEY,
  until TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assistant_conversations_user ON assistant_conversations(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_assistant_turns_conversation ON assistant_turns(conversation_id, id);
CREATE INDEX IF NOT EXISTS idx_assistant_usage_date ON assistant_usage(created_at);
