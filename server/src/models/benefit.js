const pool = require('../db/pool');
const { COMMISSION_RATE } = require('./livraison');

/**
 * Global benefits KPIs — aggregated from all CLOTURE non-archived livraisons.
 * Accepts optional date range to scope metrics.
 */
async function getGlobalBenefits({ date_from, date_to, commercial_id } = {}) {
  const params = [];
  let idx = 1;

  let dateWhere = '';
  let prelevDateWhere = '';
  let ecartDateWhere = '';
  let stockDateWhere = '';

  if (date_from) {
    dateWhere += ` AND l.closed_at::date >= $${idx}`;
    prelevDateWhere += ` AND expense_date >= $${idx}`;
    ecartDateWhere += ` AND declared_at::date >= $${idx}`;
    stockDateWhere += ` AND COALESCE(movement_date, created_at::date) >= $${idx}`;
    params.push(date_from); idx++;
  }
  if (date_to) {
    dateWhere += ` AND l.closed_at::date <= $${idx}`;
    prelevDateWhere += ` AND expense_date <= $${idx}`;
    ecartDateWhere += ` AND declared_at::date <= $${idx}`;
    stockDateWhere += ` AND COALESCE(movement_date, created_at::date) <= $${idx}`;
    params.push(date_to); idx++;
  }
  
  // When scoping to a specific commercial:
  // - dateWhere already filters livraisons by commercial_id (l.commercial_id = $N)
  // - prelevements has no commercial_id column → set to 0 (they are global company expenses)
  // - livraison_ecarts links via livraison_id, so we must join livraisons to filter
  // - stock_purchases are global → set to 0
  let commercialJoinEcart = '';
  if (commercial_id) {
    dateWhere += ` AND l.commercial_id = $${idx}`;
    // prelevements: no commercial_id col — will be forced to 0 via a flag in the CTE
    // ecarts: need to join livraisons
    commercialJoinEcart = `JOIN livraisons le_l ON le.livraison_id = le_l.id AND le_l.commercial_id = $${idx}`;
    // stock purchases: global, return 0
    stockDateWhere += ` AND 1=0`;
    params.push(commercial_id); idx++;
  }

  // Build the prelevement CTE: skip (SUM = 0) if filtering by commercial
  const prelevCTE = commercial_id
    ? `prelevement_total AS (SELECT 0::NUMERIC(12,3) AS total)`
    : `prelevement_total AS (
        SELECT COALESCE(SUM(amount), 0)::NUMERIC(12,3) AS total
        FROM prelevements
        WHERE status = 'VALIDE' ${prelevDateWhere}
      )`;

  // Build the ecart CTE: join through livraisons if filtering by commercial
  const ecartCTE = `ecart_total AS (
      SELECT COALESCE(SUM(le.amount), 0)::NUMERIC(12,3) AS total
      FROM livraison_ecarts le
      ${commercialJoinEcart}
      WHERE 1=1 ${ecartDateWhere}
    )`;

  const query = `
    WITH product_sales AS (
      SELECT
        li.product_id,
        SUM(li.qte_vendue * li.prix_ttc)                       AS ca,
        SUM(li.qte_vendue * p.purchase_price)                  AS cost,
        SUM(li.qte_vendue * (li.prix_ttc - p.purchase_price))  AS benefit
      FROM livraison_items li
      JOIN livraisons l ON li.livraison_id = l.id
      JOIN products p   ON li.product_id = p.id
      WHERE l.status = 'CLOTURE' AND l.is_archived = false
        ${dateWhere}
      GROUP BY li.product_id
    ),
    -- CA from commission-type commercials ONLY — used for commission_total deduction.
    -- MUST be a separate CTE; product_sales above includes ALL commercials
    -- so ca_total reflects total business revenue, not just commission-eligible.
    commission_ca AS (
      SELECT COALESCE(SUM(li.qte_vendue * li.prix_ttc), 0)::NUMERIC(12,3) AS total
      FROM livraison_items li
      JOIN livraisons l ON li.livraison_id = l.id
      JOIN users u      ON l.commercial_id = u.id AND u.remuneration_type = 'COMMISSION'
      WHERE l.status = 'CLOTURE' AND l.is_archived = false
        ${dateWhere}
    ),
    ${prelevCTE},
    ${ecartCTE},
    stock_purchase_total AS (
      -- Total cash spent buying stock in the period: each manual addition is a
      -- purchase at its snapshotted unit_price (see stock-cost migration).
      SELECT COALESCE(SUM(quantity * unit_price), 0)::NUMERIC(12,3) AS total
      FROM stock_movements
      WHERE type = 'AJUSTEMENT' AND quantity > 0 AND unit_price IS NOT NULL
        ${stockDateWhere}
    )
    SELECT
      COALESCE(SUM(ps.ca), 0)::NUMERIC(12,3)            AS ca_total,
      COALESCE(SUM(ps.benefit), 0)::NUMERIC(12,3)       AS benefit_gross,
      (SELECT total FROM prelevement_total)              AS prelevement_total,
      (SELECT total FROM ecart_total)                    AS ecart_total,
      (SELECT total FROM stock_purchase_total)           AS stock_purchase_total,
      -- Commissions = COMMISSION_RATE × CA from commission-type commercials only
      ROUND((SELECT total FROM commission_ca) * ${COMMISSION_RATE}, 3) AS commission_total,
      COALESCE(SUM(ps.benefit), 0)::NUMERIC(12,3)
        - ROUND((SELECT total FROM commission_ca) * ${COMMISSION_RATE}, 3)
        - (SELECT total FROM prelevement_total)
        - (SELECT total FROM ecart_total)                 AS benefit_net,
      CASE WHEN SUM(ps.ca) > 0
        THEN ROUND((SUM(ps.benefit) / SUM(ps.ca)) * 100, 1)
        ELSE 0 END                                       AS margin_avg,
      COUNT(*) FILTER (WHERE ps.benefit > 0)::INT        AS profitable_count
    FROM product_sales ps
  `;

  const { rows } = await pool.query(query, params);
  return rows[0] || { ca_total: 0, benefit_gross: 0, prelevement_total: 0, ecart_total: 0, stock_purchase_total: 0, commission_total: 0, benefit_net: 0, margin_avg: 0, profitable_count: 0 };
}

/**
 * Product-level benefit breakdown.
 * Supports filters, sort, and pagination — mirrors the frontend table.
 */
async function getProductBenefits({
  category, search, date_from, date_to, commercial_id,
  sort_by = 'benefit', sort_dir = 'desc',
  page = 1, limit = 50,
} = {}) {
  // Whitelist sort columns (prevent injection)
  const ALLOWED_SORTS = [
    'id', 'name', 'category', 'purchase_price', 'selling_price_ttc',
    'total_sold', 'ca', 'cost', 'benefit', 'margin_pct',
  ];
  const col = ALLOWED_SORTS.includes(sort_by) ? sort_by : 'benefit';
  const dir = sort_dir === 'asc' ? 'ASC' : 'DESC';

  const params = [];
  let filterIdx = 1;

  // Build date filter for CTE
  let dateWhere = '';
  if (date_from) { dateWhere += ` AND l.closed_at::date >= $${filterIdx++}`; params.push(date_from); }
  if (date_to)   { dateWhere += ` AND l.closed_at::date <= $${filterIdx++}`; params.push(date_to);   }
  if (commercial_id) { dateWhere += ` AND l.commercial_id = $${filterIdx++}`; params.push(commercial_id); }

  // Build product-level filters
  let productWhere = '';
  if (category) { productWhere += ` AND p.category = $${filterIdx++}`; params.push(category); }
  if (search)   { productWhere += ` AND (p.name ILIKE $${filterIdx} OR p.id ILIKE $${filterIdx})`;
                   params.push(`%${search}%`); filterIdx++; }

  const offset = (page - 1) * limit;

  // Pass limit/offset as last params
  params.push(limit, offset);

  const query = `
    WITH product_sales AS (
      SELECT
        li.product_id,
        SUM(li.qte_vendue)::INT                                 AS total_sold,
        SUM(li.qte_vendue * li.prix_ttc)::NUMERIC(12,3)        AS ca,
        SUM(li.qte_vendue * p2.purchase_price)::NUMERIC(12,3)  AS cost,
        SUM(li.qte_vendue * (li.prix_ttc - p2.purchase_price))
          ::NUMERIC(12,3)                                       AS benefit
      FROM livraison_items li
      JOIN livraisons l ON li.livraison_id = l.id
      JOIN products p2  ON li.product_id = p2.id
      WHERE l.status = 'CLOTURE' AND l.is_archived = false
        ${dateWhere}
      GROUP BY li.product_id
    )
    SELECT
      p.id, p.barcode, p.name, p.category,
      p.purchase_price, p.selling_price_ttc,
      COALESCE(ps.total_sold, 0)  AS total_sold,
      COALESCE(ps.ca, 0)          AS ca,
      COALESCE(ps.cost, 0)        AS cost,
      COALESCE(ps.benefit, 0)     AS benefit,
      CASE WHEN COALESCE(ps.ca, 0) > 0
        THEN ROUND((COALESCE(ps.benefit, 0) / ps.ca) * 100, 1)
        ELSE 0 END                AS margin_pct,
      COUNT(*) OVER()::INT        AS total_count,
      -- Window sums over the WHOLE filtered set (pre-LIMIT), so the "TOTAL"
      -- row reflects the entire category/search, not just the current page.
      SUM(COALESCE(ps.total_sold, 0)) OVER()::INT             AS grand_total_sold,
      SUM(COALESCE(ps.ca, 0)) OVER()::NUMERIC(14,3)           AS grand_ca,
      SUM(COALESCE(ps.cost, 0)) OVER()::NUMERIC(14,3)         AS grand_cost,
      SUM(COALESCE(ps.benefit, 0)) OVER()::NUMERIC(14,3)      AS grand_benefit
    FROM products p
    LEFT JOIN product_sales ps ON p.id = ps.product_id
    WHERE p.is_active = true
      ${productWhere}
    ORDER BY ${col} ${dir}, p.name ASC
    LIMIT $${filterIdx++} OFFSET $${filterIdx}
  `;

  const { rows } = await pool.query(query, params);
  const total = rows.length > 0 ? rows[0].total_count : 0;

  // Totals across the whole filtered set (from the window sums on any row).
  const totals = rows.length > 0
    ? {
        total_sold: Number(rows[0].grand_total_sold),
        ca: Number(rows[0].grand_ca),
        cost: Number(rows[0].grand_cost),
        benefit: Number(rows[0].grand_benefit),
      }
    : { total_sold: 0, ca: 0, cost: 0, benefit: 0 };

  // Strip the window/count helpers from rows before returning
  const products = rows.map(
    ({ total_count, grand_total_sold, grand_ca, grand_cost, grand_benefit, ...rest }) => rest
  );

  return { products, total, totals };
}

/**
 * Live inventory valuation at selling price — a point-in-time snapshot,
 * deliberately independent of any date range (unlike the profit KPIs).
 * Mirrors the dashboard's stock-hero figures so the Bénéfices page can show
 * "money still tied up in unsold stock" alongside purchases and sales.
 */
async function getStockValuation() {
  const { rows } = await pool.query(`
    SELECT
      (SELECT COALESCE(SUM(ds.quantity * p.selling_price_ttc), 0)::NUMERIC(14,3)
         FROM depot_stock ds
         JOIN products p ON ds.product_id = p.id
         WHERE p.is_active = true)                                    AS depot_ca,
      (SELECT COALESCE(SUM((li.qte_chargee - li.qte_vendue) * li.prix_ttc), 0)::NUMERIC(14,3)
         FROM livraison_items li
         JOIN livraisons l ON li.livraison_id = l.id
         WHERE l.status IN ('CONFIRME', 'EN_COURS', 'EN_RETOUR') AND l.is_archived = false) AS charge_ca
  `);
  return rows[0] || { depot_ca: 0, charge_ca: 0 };
}

/**
 * Sales per commercial, on the same basis as the product figures (CLOTURE
 * livraisons by closed_at) so both views of a period add up to the same CA.
 */
async function getCommercialSales({ date_from, date_to } = {}) {
  const params = [];
  let dateWhere = '';
  if (date_from) { params.push(date_from); dateWhere += ` AND l.closed_at::date >= $${params.length}`; }
  if (date_to)   { params.push(date_to);   dateWhere += ` AND l.closed_at::date <= $${params.length}`; }

  const { rows } = await pool.query(`
    SELECT
      u.id, u.full_name, u.is_hidden,
      COUNT(DISTINCT l.id)::INT                                AS livraisons,
      COALESCE(SUM(li.qte_vendue), 0)::INT                     AS total_sold,
      COALESCE(SUM(li.qte_vendue * li.prix_ttc), 0)::NUMERIC(14,3) AS ca
    FROM users u
    LEFT JOIN livraisons l ON l.commercial_id = u.id
      AND l.status = 'CLOTURE' AND l.is_archived = false
      ${dateWhere}
    LEFT JOIN livraison_items li ON li.livraison_id = l.id
    WHERE (u.role = 'COMMERCIAL' AND u.is_active AND NOT u.is_hidden) OR l.id IS NOT NULL
    GROUP BY u.id, u.full_name, u.is_hidden
    ORDER BY ca DESC, u.full_name ASC
  `, params);
  return rows;
}

module.exports = { getGlobalBenefits, getProductBenefits, getStockValuation, getCommercialSales };
