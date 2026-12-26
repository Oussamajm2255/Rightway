const pool = require('../../db/readOnlyPool');
const { day } = require('./format');

const query = async (text, params) => (await pool.query(text, params)).rows;

const LATE_AFTER_DAYS = { EN_ATTENTE_COMMERCIAL: 3, CONFIRME: 3, EN_COURS: 5, EN_RETOUR: 2 };

// Hidden accounts are never named, as in the rest of the app
const COMMERCIAL_NAME = `CASE WHEN u.is_hidden THEN 'Ancien commercial' ELSE u.full_name END`;
const ON_THE_ROAD = `l.status IN ('CONFIRME', 'EN_COURS', 'EN_RETOUR') AND NOT l.is_archived`;

function findCommercials() {
  return query(
    `SELECT u.id, u.full_name, u.role, u.is_active, u.remuneration_type, u.salary_amount
     FROM users u
     WHERE NOT u.is_hidden AND (u.role = 'COMMERCIAL' OR EXISTS (SELECT 1 FROM livraisons l WHERE l.commercial_id = u.id))
     ORDER BY u.is_active DESC, u.full_name`
  );
}

const STILL_SELLS = 10; // units sold in 30 days: from there, running out of a product costs sales
const ALMOST_EMPTY = 1; // units: nothing left to load

/** For each product, how many of the last 30 evenings the depot had nothing left, and since when it is empty now. */
async function findEmptyDays() {
  const moves = await query(
    `SELECT product_id, (created_at AT TIME ZONE 'Africa/Tunis')::date::text AS day,
            SUM(CASE type WHEN 'SORTIE' THEN -ABS(quantity) WHEN 'RETOUR' THEN ABS(quantity) ELSE quantity END)::int AS change
     FROM stock_movements WHERE created_at > NOW() - INTERVAL '31 days' GROUP BY 1, 2`
  );
  const changes = new Map(moves.map((m) => [`${m.product_id} ${m.day}`, m.change]));
  const evenings = Array.from({ length: 30 }, (_, i) => day(new Date(), i)); // from today backwards
  return ({ id, depot }) => {
    let level = depot;
    let count = 0;
    let since = null;
    let isStillEmpty = depot <= ALMOST_EMPTY;
    for (const evening of evenings) {
      if (level <= ALMOST_EMPTY) {
        count += 1;
        if (isStillEmpty) since = evening;
      } else {
        isStillEmpty = false;
      }
      level -= changes.get(`${id} ${evening}`) || 0;
    }
    return { empty_days: count, empty_since: since };
  };
}

/** Every product on sale: price, what is left, and how fast it sells (last 30 days). */
async function readStock() {
  const [products, emptyDays] = await Promise.all([query(
    `WITH vendu AS (
       SELECT li.product_id,
              COALESCE(SUM(li.qte_vendue) FILTER (WHERE COALESCE(l.closed_at, NOW()) >= NOW() - INTERVAL '30 days'), 0)::int AS sold_30d,
              MAX(COALESCE(l.closed_at, NOW())) FILTER (WHERE li.qte_vendue > 0) AS last_sale_at
       FROM livraison_items li JOIN livraisons l ON l.id = li.livraison_id
       WHERE l.status IN ('CLOTURE', 'EN_COURS', 'EN_RETOUR') AND NOT l.is_archived
       GROUP BY 1
     ), route AS (
       SELECT li.product_id, SUM(li.qte_chargee - li.qte_vendue)::int AS quantity
       FROM livraison_items li JOIN livraisons l ON l.id = li.livraison_id
       WHERE ${ON_THE_ROAD} GROUP BY 1
     )
     SELECT p.id, p.name, COALESCE(p.category, 'Sans catégorie') AS category,
            p.purchase_price::float8 AS purchase_price, p.selling_price_ttc::float8 AS selling_price,
            COALESCE(ds.quantity, 0) AS depot, COALESCE(route.quantity, 0) AS on_the_road,
            COALESCE(vendu.sold_30d, 0) AS sold_30d, vendu.last_sale_at, p.created_at
     FROM products p
     LEFT JOIN depot_stock ds ON ds.product_id = p.id
     LEFT JOIN vendu ON vendu.product_id = p.id
     LEFT JOIN route ON route.product_id = p.id
     WHERE p.is_active
     ORDER BY p.name`
  ), findEmptyDays()]);
  return products.map((p) => ({ ...p, ...emptyDays(p), days_left: p.sold_30d > 0 ? Math.floor(p.depot / (p.sold_30d / 30)) : null }));
}

let stockBeingRead = null;

/** Every product with its stock and recent sales. Those who ask at the same moment share one reading. */
function findStock() {
  stockBeingRead ??= readStock().finally(() => { stockBeingRead = null; });
  return stockBeingRead;
}

// Two ways to date a sale: when the livraison was closed (as Bénéfices), or when the commercial declared it
const SALES = {
  cloture: `SELECT l.closed_at::date AS day, NULL::int AS hour, l.id AS livraison_id, l.commercial_id, li.product_id,
                   li.qte_vendue AS sold, li.qte_chargee AS loaded, li.prix_ttc AS price
            FROM livraison_items li JOIN livraisons l ON l.id = li.livraison_id
            WHERE l.status = 'CLOTURE' AND NOT l.is_archived AND l.closed_at::date BETWEEN $1 AND $2`,
  declaration: `SELECT (s.logged_at AT TIME ZONE 'Africa/Tunis')::date AS day,
                       EXTRACT(HOUR FROM s.logged_at AT TIME ZONE 'Africa/Tunis')::int AS hour,
                       l.id AS livraison_id, l.commercial_id, s.product_id, s.delta AS sold, NULL::int AS loaded, li.prix_ttc AS price
                FROM livraison_sales_log s
                JOIN livraisons l ON l.id = s.livraison_id
                JOIN LATERAL (
                  SELECT prix_ttc FROM livraison_items WHERE livraison_id = l.id AND product_id = s.product_id LIMIT 1
                ) li ON true
                WHERE l.status <> 'ANNULE' AND NOT l.is_archived
                  AND (s.logged_at AT TIME ZONE 'Africa/Tunis')::date BETWEEN $1 AND $2`,
};

const WEEKDAYS = `(ARRAY['1 lundi', '2 mardi', '3 mercredi', '4 jeudi', '5 vendredi', '6 samedi', '7 dimanche'])[EXTRACT(ISODOW FROM s.day)::int]`;
const SALES_GROUPS = {
  produit: 'p.name',
  categorie: `COALESCE(p.category, 'Sans catégorie')`,
  commercial: COMMERCIAL_NAME,
  jour: `to_char(s.day, 'YYYY-MM-DD')`,
  semaine: `to_char(date_trunc('week', s.day), 'YYYY-MM-DD')`,
  mois: `to_char(s.day, 'YYYY-MM')`,
  jour_semaine: WEEKDAYS,
  heure: `lpad(s.hour::text, 2, '0') || 'h'`,
  total: `'Total'`,
};
const IN_ORDER_OF_TIME = ['jour', 'semaine', 'mois', 'jour_semaine', 'heure'];

function findSales({ from, to, group, basis = 'cloture', commercial_id = null, product = null, category = null }) {
  const order = IN_ORDER_OF_TIME.includes(group) ? 'label' : 'revenue DESC, label';
  return query(
    `SELECT ${SALES_GROUPS[group]} AS label,
            SUM(s.sold)::int AS sold, SUM(s.loaded)::int AS loaded,
            SUM(s.sold * s.price)::float8 AS revenue,
            SUM(s.sold * (s.price - p.purchase_price))::float8 AS margin,
            COUNT(DISTINCT s.livraison_id)::int AS livraisons
     FROM (${SALES[basis]}) s
     JOIN products p ON p.id = s.product_id
     JOIN users u ON u.id = s.commercial_id
     WHERE ($3::uuid IS NULL OR s.commercial_id = $3)
       AND ($4::text IS NULL OR p.name ILIKE '%' || $4 || '%' OR p.id ILIKE $4)
       AND ($5::text IS NULL OR p.category ILIKE '%' || $5 || '%')
     GROUP BY 1 ORDER BY ${order}`,
    [from, to, commercial_id, product, category]
  );
}

const LIVRAISONS = `
  SELECT l.id, l.reference, l.status, l.commercial_id, ${COMMERCIAL_NAME} AS commercial, l.created_at, l.closed_at,
         l.confirmed_by_commercial_at, l.end_declared_at, l.is_archived, l.return_reason,
         COALESCE(l.confirmed_by_commercial_at, l.created_at) AS on_the_road_since,
         COALESCE(i.loaded, 0)::int AS loaded, COALESCE(i.sold, 0)::int AS sold,
         COALESCE(i.revenue, 0)::float8 AS revenue, COALESCE(i.load_value, 0)::float8 AS load_value,
         COALESCE(e.amount, 0)::float8 AS ecarts
  FROM livraisons l
  JOIN users u ON u.id = l.commercial_id
  LEFT JOIN LATERAL (
    SELECT SUM(qte_chargee) AS loaded, SUM(qte_vendue) AS sold, SUM(qte_vendue * prix_ttc) AS revenue, SUM(qte_chargee * prix_ttc) AS load_value
    FROM livraison_items WHERE livraison_id = l.id
  ) i ON true
  LEFT JOIN LATERAL (SELECT SUM(amount) AS amount FROM livraison_ecarts WHERE livraison_id = l.id) e ON true`;

function findLivraisons({ status = null, commercial_id = null, from = null, to = null }) {
  return query(
    `${LIVRAISONS}
     WHERE NOT l.is_archived AND ($1::text IS NULL OR l.status = $1) AND ($2::uuid IS NULL OR l.commercial_id = $2)
       AND ($3::date IS NULL OR l.created_at::date >= $3) AND ($4::date IS NULL OR l.created_at::date <= $4)
     ORDER BY l.created_at DESC`,
    [status, commercial_id, from, to]
  );
}

/** Livraisons open for longer than usual, the longest first. */
async function findLateLivraisons() {
  const open = await query(`${LIVRAISONS} WHERE NOT l.is_archived AND l.status = ANY($1) ORDER BY l.created_at`, [Object.keys(LATE_AFTER_DAYS)]);
  return open
    .map((l) => ({ ...l, days: Math.floor((Date.now() - new Date(l.status === 'EN_RETOUR' ? l.end_declared_at || l.created_at : l.on_the_road_since)) / 86_400_000) }))
    .filter((l) => l.days >= LATE_AFTER_DAYS[l.status])
    .sort((a, b) => b.days - a.days);
}

async function findLivraison(reference) {
  const [livraison] = await query(`${LIVRAISONS} WHERE l.reference ILIKE '%' || $1 || '%' ORDER BY l.created_at DESC LIMIT 1`, [reference]);
  if (!livraison) return null;
  const [items, sales, ecarts, avances, ajouts] = await Promise.all([
    query(
      `SELECT p.name, li.qte_chargee AS loaded, li.qte_vendue AS sold, li.prix_ttc::float8 AS price
       FROM livraison_items li JOIN products p ON p.id = li.product_id
       WHERE li.livraison_id = $1 ORDER BY li.qte_vendue * li.prix_ttc DESC, p.name`, [livraison.id]
    ),
    query(
      `SELECT date_trunc('hour', logged_at) AS hour, COUNT(*)::int AS declarations, SUM(delta)::int AS sold
       FROM livraison_sales_log WHERE livraison_id = $1 GROUP BY 1 ORDER BY 1`, [livraison.id]
    ),
    query('SELECT amount::float8 AS amount, justification, status, declared_at FROM livraison_ecarts WHERE livraison_id = $1 ORDER BY declared_at', [livraison.id]),
    query('SELECT amount::float8 AS amount, payment_method, status, created_at FROM livraison_avances WHERE livraison_id = $1 ORDER BY created_at', [livraison.id]),
    query(
      `SELECT a.status, a.reason, a.requested_at, string_agg(p.name || ' x' || i.quantity, ', ') AS products
       FROM livraison_ajouts a JOIN livraison_ajout_items i ON i.ajout_id = a.id JOIN products p ON p.id = i.product_id
       WHERE a.livraison_id = $1 GROUP BY a.id ORDER BY a.requested_at`, [livraison.id]
    ),
  ]);
  return { ...livraison, items, sales, ecarts_list: ecarts, avances, ajouts };
}

/** What each commercial did in the period, on livraisons closed in it. */
function findPerformance({ from, to }) {
  return query(
    `SELECT u.id, u.full_name AS name, u.is_active, u.role, u.remuneration_type, u.salary_amount::float8 AS salary, u.vehicle_plate AS plate,
            (u.created_at AT TIME ZONE 'Africa/Tunis')::date::text AS since,
            (SELECT MAX(l.created_at) FROM livraisons l WHERE l.commercial_id = u.id AND l.status NOT IN ('ANNULE', 'EN_ATTENTE_COMMERCIAL')) AS last_tour_at,
            COALESCE(s.livraisons, 0)::int AS livraisons, COALESCE(s.sold, 0)::int AS sold, COALESCE(s.loaded, 0)::int AS loaded,
            COALESCE(s.revenue, 0)::float8 AS revenue, COALESCE(s.margin, 0)::float8 AS margin, s.days::float8 AS average_days, s.last_closed_at,
            (SELECT COUNT(*) FROM livraisons l WHERE l.commercial_id = u.id AND l.status = 'ANNULE' AND l.created_at::date BETWEEN $1 AND $2)::int AS cancelled,
            (SELECT COUNT(*) FROM livraisons l WHERE l.commercial_id = u.id AND ${ON_THE_ROAD})::int AS open_now,
            (SELECT COALESCE(SUM(e.amount), 0) FROM livraison_ecarts e JOIN livraisons l ON l.id = e.livraison_id
             WHERE l.commercial_id = u.id AND e.declared_at::date BETWEEN $1 AND $2)::float8 AS ecarts,
            (SELECT COALESCE(SUM(e.amount), 0) FROM livraison_ecarts e JOIN livraisons l ON l.id = e.livraison_id
             WHERE l.commercial_id = u.id AND e.status <> 'PAID')::float8 AS ecarts_unpaid,
            (SELECT COALESCE(SUM(a.amount), 0) FROM livraison_avances a
             WHERE a.commercial_id = u.id AND a.status = 'ACCEPTE' AND a.created_at::date BETWEEN $1 AND $2)::float8 AS avances,
            (SELECT COALESCE(SUM(p.amount), 0) FROM prelevements p
             WHERE p.commercial_id = u.id AND p.status = 'VALIDE' AND COALESCE(p.reference, '') NOT LIKE 'SAL-%' AND p.expense_date BETWEEN $1 AND $2)::float8 AS costs,
            (SELECT COUNT(*) FROM client_visits v WHERE v.commercial_id = u.id AND NOT v.is_first
             AND (v.visited_at AT TIME ZONE 'Africa/Tunis')::date BETWEEN $1 AND $2)::int AS visits
     FROM users u
     LEFT JOIN (
       SELECT l.commercial_id, COUNT(DISTINCT l.id) AS livraisons, SUM(li.qte_vendue) AS sold, SUM(li.qte_chargee) AS loaded,
              SUM(li.qte_vendue * li.prix_ttc) AS revenue, SUM(li.qte_vendue * (li.prix_ttc - p.purchase_price)) AS margin,
              AVG(EXTRACT(EPOCH FROM l.closed_at - l.created_at) / 86400) AS days, MAX(l.closed_at) AS last_closed_at
       FROM livraisons l JOIN livraison_items li ON li.livraison_id = l.id JOIN products p ON p.id = li.product_id
       WHERE l.status = 'CLOTURE' AND NOT l.is_archived AND l.closed_at::date BETWEEN $1 AND $2
       GROUP BY 1
     ) s ON s.commercial_id = u.id
     WHERE NOT u.is_hidden AND ((u.role = 'COMMERCIAL' AND u.is_active) OR s.livraisons > 0)
     ORDER BY revenue DESC, u.full_name`,
    [from, to]
  );
}

function findStockMovements({ from, to, type = null, product = null }) {
  return query(
    `SELECT m.type, p.name AS product, m.quantity, m.unit_price::float8 AS unit_price, m.reason, m.company_name, m.invoice_number,
            l.reference AS livraison, CASE WHEN u.is_hidden THEN 'Ancien compte' ELSE u.full_name END AS by,
            COALESCE(m.movement_date, m.created_at::date)::text AS day, m.created_at
     FROM stock_movements m
     JOIN products p ON p.id = m.product_id
     LEFT JOIN livraisons l ON l.id = m.livraison_id
     LEFT JOIN users u ON u.id = m.created_by
     WHERE COALESCE(m.movement_date, m.created_at::date) BETWEEN $1 AND $2 AND ($3::text IS NULL OR m.type = $3)
       AND ($4::text IS NULL OR p.name ILIKE '%' || $4 || '%' OR p.id ILIKE $4)
     ORDER BY m.created_at DESC`,
    [from, to, type, product]
  );
}

const EXPENSE_GROUPS = {
  categorie: `COALESCE(parent.name || ' > ', '') || c.name`,
  mois: `to_char(p.expense_date, 'YYYY-MM')`,
  commercial: `COALESCE(${COMMERCIAL_NAME}, 'Entreprise')`,
};
const EXPENSES = `
  FROM prelevements p
  JOIN prelevement_categories c ON c.id = p.category_id
  LEFT JOIN prelevement_categories parent ON parent.id = c.parent_id
  LEFT JOIN users u ON u.id = p.commercial_id
  WHERE p.expense_date BETWEEN $1 AND $2 AND p.status = $3
    AND ($4::text IS NULL OR p.description ILIKE '%' || $4 || '%' OR c.name ILIKE '%' || $4 || '%' OR parent.name ILIKE '%' || $4 || '%')`;

function findExpenseTotals({ from, to, group, status = 'VALIDE', search = null }) {
  return query(
    `SELECT ${EXPENSE_GROUPS[group]} AS label, SUM(p.amount)::float8 AS amount, COUNT(*)::int AS count ${EXPENSES}
     GROUP BY 1 ORDER BY ${group === 'mois' ? 'label' : 'amount DESC'}`,
    [from, to, status, search]
  );
}

/** What each category is made of: "Location voiture - 21 décembre 2026" counts as "Location voiture". */
function findExpenseItems({ from, to, status = 'VALIDE', search = null }) {
  return query(
    `SELECT ${EXPENSE_GROUPS.categorie} AS category,
            COALESCE(NULLIF(TRIM(regexp_replace(p.description, '\\s+-\\s+.*\\d{4}\\s*$', '')), ''), 'Sans description') AS label,
            SUM(p.amount)::float8 AS amount, COUNT(*)::int AS count ${EXPENSES}
     GROUP BY 1, 2 ORDER BY amount DESC`,
    [from, to, status, search]
  );
}

function findExpenses({ from, to, status = 'VALIDE', search = null }) {
  return query(
    `SELECT p.expense_date::text AS day, p.amount::float8 AS amount, ${EXPENSE_GROUPS.categorie} AS category, p.description,
            ${EXPENSE_GROUPS.commercial} AS commercial ${EXPENSES}
     ORDER BY p.expense_date DESC, p.id DESC`,
    [from, to, status, search]
  );
}

/** Fuel, by whoever it was paid for. The car is not recorded: plate is the one of a commercial's account. */
function findFuel({ from, to }) {
  return query(
    `SELECT p.commercial_id AS user_id, COALESCE(${COMMERCIAL_NAME}, 'Entreprise') AS name, CASE WHEN u.role = 'COMMERCIAL' THEN UPPER(REGEXP_REPLACE(u.vehicle_plate, '\\s', '', 'g')) END AS plate,
            SUM(p.amount)::float8 AS amount, COUNT(*)::int AS count, (ARRAY_AGG(p.description ORDER BY p.amount DESC))[1:4] AS examples ${EXPENSES}
       AND p.description || ' ' || c.name ~* 'ga[sz].{0,2}il|carburant|essence|mazout'
     GROUP BY 1, 2, 3 ORDER BY amount DESC`,
    [from, to, 'VALIDE', null]
  );
}

function findFixedCharges() {
  return query(
    `SELECT r.amount::float8 AS amount, r.description, r.frequency, r.generation_days AS days, r.generation_day AS day,
            r.generation_weekday AS weekday, r.generation_month AS month, c.name AS category
     FROM recurring_prelevements r JOIN prelevement_categories c ON c.id = r.category_id
     WHERE r.is_active ORDER BY r.amount DESC`
  );
}

/** Expenses of a period by origin: scheduled ones, generated salaries, and everything typed by hand. */
async function findExpenseKinds({ from, to }) {
  const [kinds] = await query(
    `SELECT COALESCE(SUM(amount) FILTER (WHERE status = 'VALIDE' AND reference LIKE 'REC-%'), 0)::float8 AS scheduled,
            COALESCE(SUM(amount) FILTER (WHERE status = 'VALIDE' AND reference LIKE 'SAL-%'), 0)::float8 AS salaries,
            COALESCE(SUM(amount) FILTER (WHERE status = 'VALIDE' AND COALESCE(reference, '') !~ '^(REC|SAL)-'), 0)::float8 AS others,
            COALESCE(SUM(amount) FILTER (WHERE status = 'EN_ATTENTE'), 0)::float8 AS pending
     FROM prelevements WHERE expense_date BETWEEN $1 AND $2`,
    [from, to]
  );
  return kinds;
}

/** Who will get a salary for that month and has none recorded yet. */
function findUnrecordedSalaries({ from, to }) {
  return query(
    `SELECT u.full_name AS name, u.salary_amount::float8 AS salary, (u.created_at AT TIME ZONE 'Africa/Tunis')::date::text AS since
     FROM users u
     WHERE u.is_active AND NOT u.is_hidden AND u.remuneration_type = 'SALAIRE' AND u.salary_amount > 0
       AND NOT EXISTS (SELECT 1 FROM prelevements p WHERE p.reference LIKE 'SAL-' || u.id || '-%' AND p.expense_date BETWEEN $1 AND $2)
     ORDER BY u.salary_amount DESC, u.full_name`,
    [from, to]
  );
}

/** How far the data goes back, and how many stores are registered. */
async function findBasics() {
  const [basics] = await query(
    `SELECT (SELECT MIN(created_at) FROM livraisons)::date::text AS first_day, (SELECT COUNT(*) FROM clients)::int AS stores`
  );
  return basics;
}

/** What only the Super Admin can move forward. */
async function findPending() {
  const [annulations, ecarts, avances, prelevements, ajouts, retours] = await Promise.all([
    query(`SELECT l.id, l.reference, ${COMMERCIAL_NAME} AS commercial, l.annulation_requested_at AS since
           FROM livraisons l JOIN users u ON u.id = l.commercial_id WHERE l.status = 'EN_ATTENTE_ANNULATION' AND NOT l.is_archived`),
    query(`SELECT l.id, l.reference, ${COMMERCIAL_NAME} AS commercial, e.amount::float8 AS amount, e.status, e.justification, e.declared_at AS since
           FROM livraison_ecarts e JOIN livraisons l ON l.id = e.livraison_id JOIN users u ON u.id = l.commercial_id
           WHERE e.status IN ('PENDING', 'PAYMENT_REQUESTED')`),
    query(`SELECT l.id, l.reference, ${COMMERCIAL_NAME} AS commercial, a.amount::float8 AS amount, a.payment_method, a.created_at AS since
           FROM livraison_avances a JOIN livraisons l ON l.id = a.livraison_id JOIN users u ON u.id = l.commercial_id WHERE a.status = 'EN_ATTENTE'`),
    query(`SELECT p.amount::float8 AS amount, p.description, c.name AS category, p.created_at AS since
           FROM prelevements p JOIN prelevement_categories c ON c.id = p.category_id WHERE p.status = 'EN_ATTENTE'`),
    query(`SELECT l.id, l.reference, ${COMMERCIAL_NAME} AS commercial, a.reason, a.requested_at AS since
           FROM livraison_ajouts a JOIN livraisons l ON l.id = a.livraison_id JOIN users u ON u.id = l.commercial_id WHERE a.status = 'EN_ATTENTE'`),
    query(`SELECT l.id, l.reference, ${COMMERCIAL_NAME} AS commercial, l.end_declared_at AS since
           FROM livraisons l JOIN users u ON u.id = l.commercial_id
           WHERE l.status = 'EN_RETOUR' AND l.retour_confirmed_by_admin_at IS NULL AND NOT l.is_archived`),
  ]);
  return { annulations, ecarts, avances, prelevements, ajouts, retours };
}

function findClients({ commercial_id = null, search = null }) {
  return query(
    `SELECT c.name, c.address, ${COMMERCIAL_NAME} AS commercial, c.created_at,
            COUNT(v.id) FILTER (WHERE NOT v.is_first)::int AS visits, MAX(v.visited_at) AS last_visit_at
     FROM clients c JOIN users u ON u.id = c.commercial_id LEFT JOIN client_visits v ON v.client_id = c.id
     WHERE ($1::uuid IS NULL OR c.commercial_id = $1) AND ($2::text IS NULL OR c.name ILIKE '%' || $2 || '%' OR c.address ILIKE '%' || $2 || '%')
     GROUP BY c.id, u.id ORDER BY last_visit_at NULLS FIRST`,
    [commercial_id, search]
  );
}

function findUsers() {
  return query(
    `SELECT full_name AS name, role, is_active, remuneration_type, salary_amount::float8 AS salary, last_login_at, created_at
     FROM users WHERE NOT is_hidden ORDER BY role, full_name`
  );
}

function findEvents({ user_id, from, to, search = null }) {
  return query(
    `SELECT n.created_at, n.message, n.livraison_id FROM notifications n
     WHERE n.user_id = $1 AND (n.created_at AT TIME ZONE 'Africa/Tunis')::date BETWEEN $2 AND $3
       AND ($4::text IS NULL OR n.message ILIKE '%' || $4 || '%')
     ORDER BY n.created_at DESC`,
    [user_id, from, to, search]
  );
}

module.exports = {
  STILL_SELLS,
  LATE_AFTER_DAYS, SALES_GROUPS, EXPENSE_GROUPS,
  findCommercials, findStock, findSales, findLivraisons, findLateLivraisons, findLivraison, findPerformance, findStockMovements,
  findExpenseTotals, findExpenseItems, findExpenseKinds, findUnrecordedSalaries, findBasics, findExpenses, findFuel, findFixedCharges, findPending, findClients, findUsers, findEvents,
};
