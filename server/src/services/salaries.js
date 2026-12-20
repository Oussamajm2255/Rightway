const pool = require('../db/pool');
const prelevementModel = require('../models/prelevement');

const pad = (n) => String(n).padStart(2, '0');

/**
 * The month a salary run pays for: always the one before the run. Salaries are
 * dated on its last day, so Bénéfices counts them with the work they pay.
 */
function salaryPeriod(today) {
  const lastDay = new Date(today.getFullYear(), today.getMonth(), 0);
  const yyyymm = `${lastDay.getFullYear()}${pad(lastDay.getMonth() + 1)}`;
  return {
    yyyymm,
    label: lastDay.toLocaleString('fr-FR', { month: 'long', year: 'numeric' }),
    expense_date: `${lastDay.getFullYear()}-${pad(lastDay.getMonth() + 1)}-${pad(lastDay.getDate())}`,
  };
}

/**
 * Create the pending salaries of the previous month. Safe to run again: a
 * person who already has that month's salary is skipped.
 */
async function generateSalaries(today, declared_by) {
  const { yyyymm, label, expense_date } = salaryPeriod(today);

  const { rows: users } = await pool.query(`
    SELECT id, full_name, role, salary_amount
    FROM users
    WHERE is_active = true
      AND is_hidden = false
      AND remuneration_type = 'SALAIRE'
      AND salary_amount > 0
  `);
  if (users.length === 0) return { eligible: 0, created: 0, label };

  const { rows: cats } = await pool.query(
    `SELECT id FROM prelevement_categories WHERE name ILIKE 'Charges du personnel' AND parent_id IS NULL LIMIT 1`
  );
  const category = cats[0] || await prelevementModel.createCategory({ name: 'Charges du personnel' });

  let created = 0;
  for (const u of users) {
    const reference = `SAL-${u.id}-${yyyymm}`;
    const { rows: existing } = await pool.query('SELECT 1 FROM prelevements WHERE reference = $1', [reference]);
    if (existing.length > 0) continue;

    await prelevementModel.createPrelevement({
      category_id: category.id,
      amount: u.salary_amount,
      description: `Salaire ${u.full_name} - ${label}`,
      reference,
      expense_date,
      declared_by,
      status: 'EN_ATTENTE',
      // Attributes the charge to the commercial in Performances Commerciaux
      commercial_id: u.role === 'COMMERCIAL' ? u.id : null,
    });
    created++;
  }
  return { eligible: users.length, created, label };
}

module.exports = { generateSalaries, salaryPeriod };
