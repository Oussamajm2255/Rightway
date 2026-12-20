const pool = require('../db/pool');

// ═══════════════════════════════════════════════
// CATEGORIES
// ═══════════════════════════════════════════════

async function getCategoryTree() {
  const { rows } = await pool.query(
    `SELECT id, name, parent_id, created_at
     FROM prelevement_categories
     ORDER BY COALESCE(parent_id, id), parent_id IS NOT NULL, name`
  );

  const map = new Map();
  const roots = [];
  for (const r of rows) {
    map.set(r.id, { ...r, children: [] });
  }
  for (const r of rows) {
    const node = map.get(r.id);
    if (r.parent_id) {
      const parent = map.get(r.parent_id);
      if (parent) parent.children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

async function getCategoryById(id) {
  const { rows } = await pool.query(
    'SELECT * FROM prelevement_categories WHERE id = $1',
    [id]
  );
  return rows[0] || null;
}

async function createCategory({ name, parent_id }) {
  const { rows } = await pool.query(
    `INSERT INTO prelevement_categories (name, parent_id)
     VALUES ($1, $2)
     RETURNING *`,
    [name, parent_id || null]
  );
  return rows[0];
}

async function updateCategory(id, { name }) {
  const { rows } = await pool.query(
    `UPDATE prelevement_categories SET name = $1, updated_at = NOW()
     WHERE id = $2 RETURNING *`,
    [name, id]
  );
  return rows[0] || null;
}

async function deleteCategory(id) {
  // ON DELETE CASCADE handles children; check for existing expenses
  const { rows: expCount } = await pool.query(
    'SELECT COUNT(*)::int AS cnt FROM prelevements WHERE category_id = $1',
    [id]
  );
  const { rows } = await pool.query(
    'DELETE FROM prelevement_categories WHERE id = $1 RETURNING *',
    [id]
  );
  return { deleted: rows[0] || null, orphanedExpenses: expCount[0]?.cnt || 0 };
}

// ═══════════════════════════════════════════════
// EXPENSES
// ═══════════════════════════════════════════════

// limit: null returns every matching row
async function findAllPrelevements({ page = 1, limit = 20, category_id, commercial_id, date_from, date_to, search } = {}) {
  let query = `
    SELECT p.*, TO_CHAR(p.expense_date, 'YYYY-MM-DD') AS expense_day, c.name AS category_name, pc.name AS parent_category_name,
           u.full_name AS declared_by_name, uc.full_name AS commercial_name
    FROM prelevements p
    JOIN prelevement_categories c ON p.category_id = c.id
    LEFT JOIN prelevement_categories pc ON c.parent_id = pc.id
    JOIN users u ON p.declared_by = u.id
    LEFT JOIN users uc ON p.commercial_id = uc.id
    WHERE 1=1`;
  const params = [];
  let idx = 1;

  if (category_id) {
    // Include children of the selected category
    query += ` AND (p.category_id = $${idx++} OR c.parent_id = $${idx - 1})`;
    params.push(category_id);
  }
  if (commercial_id) {
    query += ` AND p.commercial_id = $${idx++}`;
    params.push(commercial_id);
  }
  if (date_from) {
    query += ` AND p.expense_date >= $${idx++}`;
    params.push(date_from);
  }
  if (date_to) {
    query += ` AND p.expense_date <= $${idx++}`;
    params.push(date_to);
  }
  if (search) {
    query += ` AND (p.description ILIKE $${idx} OR p.reference ILIKE $${idx})`;
    params.push(`%${search}%`);
    idx++;
  }

  // Count — non-greedy + dotAll so this matches across the multi-line
  // SELECT clause above (a plain `.*` here never crosses a newline,
  // which silently left `total` stuck at 0 for every request).
  const countQuery = query.replace(
    /SELECT[\s\S]*?FROM/,
    `SELECT COUNT(*)::int AS total,
            COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'VALIDE'), 0)::float AS valide,
            COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'EN_ATTENTE'), 0)::float AS en_attente,
            COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'REJETE'), 0)::float AS rejete,
            COUNT(*) FILTER (WHERE p.status = 'VALIDE')::int AS valide_count,
            COUNT(*) FILTER (WHERE p.status = 'EN_ATTENTE')::int AS en_attente_count,
            COUNT(*) FILTER (WHERE p.status = 'REJETE')::int AS rejete_count
     FROM`
  );
  const { rows: [{ total, ...totals }] } = await pool.query(countQuery, params);

  query += ' ORDER BY p.expense_date DESC, p.declared_at DESC';
  if (limit) {
    query += ` LIMIT $${idx++} OFFSET $${idx++}`;
    params.push(limit, (page - 1) * limit);
  }

  const { rows } = await pool.query(query, params);
  return { expenses: rows.map(unescapeTexts), total, totals, page, limit };
}

// Form inputs are stored HTML-escaped ("01&#x2F;12"); show what was typed
const ENTITIES = { '&#x2F;': '/', '&#x27;': "'", '&quot;': '"', '&lt;': '<', '&gt;': '>', '&#x5C;': '\\', '&#96;': '`', '&amp;': '&' };

function unescapeTexts(row) {
  const decode = (text) => text && text.replace(/&(?:#x2F|#x27|quot|lt|gt|#x5C|#96|amp);/g, (entity) => ENTITIES[entity]);
  return {
    ...row,
    description: decode(row.description),
    reference: decode(row.reference),
    category_name: decode(row.category_name),
    parent_category_name: decode(row.parent_category_name),
  };
}

async function findPrelevementById(id) {
  const { rows } = await pool.query(
    `SELECT p.*, c.name AS category_name, pc.name AS parent_category_name,
            u.full_name AS declared_by_name, uc.full_name AS commercial_name
     FROM prelevements p
     JOIN prelevement_categories c ON p.category_id = c.id
     LEFT JOIN prelevement_categories pc ON c.parent_id = pc.id
     JOIN users u ON p.declared_by = u.id
     LEFT JOIN users uc ON p.commercial_id = uc.id
     WHERE p.id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function createPrelevement({ category_id, amount, description, reference, expense_date, declared_by, status = 'VALIDE', commercial_id = null }) {
  const { rows } = await pool.query(
    `INSERT INTO prelevements (category_id, amount, description, reference, expense_date, declared_by, status, commercial_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [category_id, amount, description || null, reference || null, expense_date, declared_by, status, commercial_id]
  );
  return rows[0];
}

async function updatePrelevement(id, fields) {
  const allowed = ['category_id', 'amount', 'description', 'reference', 'expense_date', 'status', 'commercial_id'];
  const sets = [];
  const params = [id];
  let idx = 2;
  for (const [key, value] of Object.entries(fields)) {
    if (allowed.includes(key) && value !== undefined) {
      sets.push(`${key} = $${idx++}`);
      params.push(value);
    }
  }
  if (sets.length === 0) return findPrelevementById(id);
  sets.push(`updated_at = NOW()`);
  const { rows } = await pool.query(
    `UPDATE prelevements SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
    params
  );
  return rows[0] || null;
}

async function deletePrelevement(id) {
  const { rows } = await pool.query(
    'DELETE FROM prelevements WHERE id = $1 RETURNING *',
    [id]
  );
  return rows[0] || null;
}

// ═══════════════════════════════════════════════
// STATS / KPI
// ═══════════════════════════════════════════════

async function getStats({ date_from, date_to } = {}) {
  // Optional date range narrows every aggregate. Bounds are parameterized
  // and appended in a fixed order: $1 = date_from, $2 = date_to when both
  // are present, $1 = whichever one is when only one is.
  const params = [];
  let rangeFilter = '';
  if (date_from) {
    params.push(date_from);
    rangeFilter += ` AND {p}.expense_date >= $${params.length}`;
  }
  if (date_to) {
    params.push(date_to);
    rangeFilter += ` AND {p}.expense_date <= $${params.length}`;
  }
  // Two variants: one for queries where prelevements is unaliased,
  // one for queries where it's aliased as "p".
  const rangePlain = rangeFilter.replaceAll('{p}.', '');
  const rangeAliased = rangeFilter.replaceAll('{p}', 'p');

  const [totals, monthly, byMain, byChild, topExpenses] = await Promise.all([
    pool.query(`
      SELECT
        COALESCE(SUM(amount), 0)::float AS total_expenses,
        COUNT(*)::int AS total_count,
        COALESCE(SUM(amount) FILTER (WHERE DATE_TRUNC('month', expense_date) = DATE_TRUNC('month', CURRENT_DATE)), 0)::float AS current_month_total,
        CASE WHEN COUNT(DISTINCT DATE_TRUNC('month', expense_date)) > 0
          THEN (SUM(amount) / COUNT(DISTINCT DATE_TRUNC('month', expense_date)))::float
          ELSE 0 END AS monthly_avg
      FROM prelevements
      WHERE status = 'VALIDE'${rangePlain}
    `, params),
    pool.query(`
      SELECT TO_CHAR(DATE_TRUNC('month', expense_date), 'YYYY-MM') AS month,
             COALESCE(SUM(amount), 0)::float AS total,
             COUNT(*)::int AS count
      FROM prelevements
      WHERE ${date_from || date_to ? "TRUE" : "expense_date >= CURRENT_DATE - INTERVAL '12 months'"} AND status = 'VALIDE'${rangePlain}
      GROUP BY month ORDER BY month
    `, params),
    pool.query(`
      SELECT c.id AS category_id, c.name AS category_name,
             COALESCE(SUM(p.amount), 0)::float AS total,
             COUNT(p.id)::int AS count
      FROM prelevement_categories c
      LEFT JOIN prelevements p ON p.category_id = c.id AND p.status = 'VALIDE'${rangeAliased}
      WHERE c.parent_id IS NULL
      GROUP BY c.id, c.name
      ORDER BY total DESC
    `, params),
    pool.query(`
      SELECT c.id AS category_id, c.name AS category_name,
             pc.name AS parent_name,
             COALESCE(SUM(p.amount), 0)::float AS total,
             COUNT(p.id)::int AS count
      FROM prelevement_categories c
      LEFT JOIN prelevements p ON p.category_id = c.id AND p.status = 'VALIDE'${rangeAliased}
      LEFT JOIN prelevement_categories pc ON c.parent_id = pc.id
      WHERE c.parent_id IS NOT NULL
      GROUP BY c.id, c.name, pc.name
      ORDER BY total DESC
    `, params),
    pool.query(`
      SELECT p.id, p.description, p.amount, p.expense_date,
             c.name AS category_name
      FROM prelevements p
      JOIN prelevement_categories c ON p.category_id = c.id
      WHERE p.status = 'VALIDE'${rangeAliased}
      ORDER BY p.amount DESC LIMIT 10
    `, params),
  ]);

  const t = totals.rows[0] || {};
  const totalExpenses = t.total_expenses || 0;

  return {
    total_expenses: totalExpenses,
    total_count: t.total_count || 0,
    current_month_total: t.current_month_total || 0,
    monthly_avg: t.monthly_avg || 0,
    monthly_trend: monthly.rows,
    by_main_category: byMain.rows.map(r => ({
      ...r,
      percentage: totalExpenses > 0 ? Math.round((r.total / totalExpenses) * 1000) / 10 : 0,
    })),
    by_child_category: byChild.rows,
    top_expenses: topExpenses.rows,
  };
}

// ═══════════════════════════════════════════════
// RECURRING EXPENSES
// ═══════════════════════════════════════════════

async function findAllRecurringPrelevements() {
  const { rows } = await pool.query(`
    SELECT r.*, c.name AS category_name, pc.name AS parent_category_name, uc.full_name AS commercial_name
    FROM recurring_prelevements r
    JOIN prelevement_categories c ON r.category_id = c.id
    LEFT JOIN prelevement_categories pc ON c.parent_id = pc.id
    LEFT JOIN users uc ON r.commercial_id = uc.id
    ORDER BY r.created_at DESC
  `);
  return rows;
}

async function findRecurringPrelevementById(id) {
  const { rows } = await pool.query(
    'SELECT * FROM recurring_prelevements WHERE id = $1',
    [id]
  );
  return rows[0] || null;
}

async function createRecurringPrelevement({
  category_id, amount, description, is_active = true, created_by,
  frequency = 'MONTHLY', generation_day = null, generation_weekday = null, generation_month = null,
  generation_days = null, commercial_id = null,
}) {
  const { rows } = await pool.query(
    `INSERT INTO recurring_prelevements
       (category_id, amount, description, is_active, created_by, frequency, generation_day, generation_weekday, generation_month, generation_days, commercial_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING *`,
    [category_id, amount, description || null, is_active, created_by, frequency, generation_day, generation_weekday, generation_month, generation_days, commercial_id]
  );
  return rows[0];
}

async function updateRecurringPrelevement(id, fields) {
  const allowed = ['category_id', 'amount', 'description', 'is_active', 'frequency', 'generation_day', 'generation_weekday', 'generation_month', 'generation_days', 'commercial_id'];
  const sets = [];
  const params = [id];
  let idx = 2;
  for (const [key, value] of Object.entries(fields)) {
    if (allowed.includes(key) && value !== undefined) {
      sets.push(`${key} = $${idx++}`);
      params.push(value);
    }
  }
  if (sets.length === 0) return findRecurringPrelevementById(id);
  sets.push(`updated_at = NOW()`);
  const { rows } = await pool.query(
    `UPDATE recurring_prelevements SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
    params
  );
  return rows[0] || null;
}

async function deleteRecurringPrelevement(id) {
  const { rows } = await pool.query(
    'DELETE FROM recurring_prelevements WHERE id = $1 RETURNING *',
    [id]
  );
  return rows[0] || null;
}

module.exports = {
  getCategoryTree,
  getCategoryById,
  createCategory,
  updateCategory,
  deleteCategory,
  findAllPrelevements,
  findPrelevementById,
  createPrelevement,
  updatePrelevement,
  deletePrelevement,
  getStats,
  findAllRecurringPrelevements,
  findRecurringPrelevementById,
  createRecurringPrelevement,
  updateRecurringPrelevement,
  deleteRecurringPrelevement,
};
