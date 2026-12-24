const pool = require('../db/pool');

/**
 * Ask to add products to a livraison on the road. The Super Admin approves,
 * then the commercial confirms, and only then does stock move. approved is set
 * when the Super Admin is asking: only the commercial is left.
 */
async function create(livraison_id, requested_by, items, reason, { approved = false } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: livRows } = await client.query(
      'SELECT status FROM livraisons WHERE id = $1 FOR UPDATE', [livraison_id]
    );
    if (livRows.length === 0) { await client.query('ROLLBACK'); return { error: 'Livraison introuvable.' }; }
    if (livRows[0].status !== 'EN_COURS') {
      await client.query('ROLLBACK');
      return { error: 'Des produits ne peuvent être ajoutés qu\'à une livraison en cours.' };
    }

    const { rows: pending } = await client.query(
      `SELECT id FROM livraison_ajouts WHERE livraison_id = $1 AND status IN ('EN_ATTENTE', 'A_RECEVOIR')`, [livraison_id]
    );
    if (pending.length > 0) {
      await client.query('ROLLBACK');
      return { error: 'Un ajout est déjà en attente pour cette livraison.' };
    }

    for (const item of items) {
      const { rows } = await client.query(
        `SELECT p.name, p.is_active, COALESCE(ds.quantity, 0) AS available
         FROM products p LEFT JOIN depot_stock ds ON ds.product_id = p.id
         WHERE p.id = $1`,
        [item.product_id]
      );
      const error = itemError(rows[0], item);
      if (error) { await client.query('ROLLBACK'); return { error }; }
    }

    const { rows: [ajout] } = await client.query(
      `INSERT INTO livraison_ajouts (livraison_id, requested_by, reason, status, approved_by, approved_at)
       VALUES ($1, $2, $3, $4, $5, CASE WHEN $5::uuid IS NULL THEN NULL ELSE NOW() END) RETURNING id`,
      [livraison_id, requested_by, reason || null, approved ? 'A_RECEVOIR' : 'EN_ATTENTE', approved ? requested_by : null]
    );
    for (const item of items) {
      await client.query(
        'INSERT INTO livraison_ajout_items (ajout_id, product_id, quantity) VALUES ($1, $2, $3)',
        [ajout.id, item.product_id, item.quantity]
      );
    }

    await client.query('COMMIT');
    return { ajout: await findById(ajout.id) };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

function itemError(product, { product_id, quantity }) {
  if (!product) return `Produit ${product_id} introuvable.`;
  if (!product.is_active) return `Le produit "${product.name}" n'est plus actif.`;
  if (product.available < quantity) {
    return `Stock insuffisant pour "${product.name}". Disponible: ${product.available}, Demandé: ${quantity}.`;
  }
  return null;
}

/**
 * Stock leaves the depot and joins the load. A product already loaded keeps
 * its frozen price; a new one takes today's price. Returns an error, or null.
 */
async function apply(client, id, livraison_id, user_id) {
  // Same product order as the other stock transactions, to avoid deadlocks
  const { rows: items } = await client.query(
    'SELECT product_id, quantity FROM livraison_ajout_items WHERE ajout_id = $1 ORDER BY product_id', [id]
  );
  for (const item of items) {
    await client.query('SELECT 1 FROM depot_stock WHERE product_id = $1 FOR UPDATE', [item.product_id]);
    const { rows: [product] } = await client.query(
      `SELECT p.name, p.is_active, p.selling_price_ttc, COALESCE(ds.quantity, 0) AS available
       FROM products p LEFT JOIN depot_stock ds ON ds.product_id = p.id
       WHERE p.id = $1`,
      [item.product_id]
    );
    const error = itemError(product, item);
    if (error) return error;

    await client.query(
      'UPDATE depot_stock SET quantity = quantity - $2, last_updated = NOW() WHERE product_id = $1',
      [item.product_id, item.quantity]
    );
    await client.query(
      `INSERT INTO stock_movements (product_id, type, quantity, livraison_id, reason, created_by)
       VALUES ($1, 'SORTIE', $2, $3, 'Ajout en cours de livraison', $4)`,
      [item.product_id, item.quantity, livraison_id, user_id]
    );

    const { rowCount } = await client.query(
      `UPDATE livraison_items SET qte_chargee = qte_chargee + $3
       WHERE id = (SELECT MIN(id) FROM livraison_items WHERE livraison_id = $1 AND product_id = $2)`,
      [livraison_id, item.product_id, item.quantity]
    );
    if (rowCount === 0) {
      await client.query(
        'INSERT INTO livraison_items (livraison_id, product_id, qte_chargee, prix_ttc) VALUES ($1, $2, $3, $4)',
        [livraison_id, item.product_id, item.quantity, product.selling_price_ttc]
      );
    }
  }

  await client.query(
    `UPDATE livraison_ajouts SET status = 'CONFIRME', decided_by = $2, decided_at = NOW() WHERE id = $1`,
    [id, user_id]
  );
  return null;
}

/**
 * Lock the livraison and its open request, then run step(client, livraison)
 * in the same transaction. step returns an error, or null.
 */
async function decide(id, livraison_id, status, step) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: [livraison] } = await client.query(
      'SELECT status, commercial_id FROM livraisons WHERE id = $1 FOR UPDATE', [livraison_id]
    );
    if (!livraison) { await client.query('ROLLBACK'); return { error: 'Livraison introuvable.' }; }

    const { rows: [ajout] } = await client.query(
      'SELECT id FROM livraison_ajouts WHERE id = $1 AND livraison_id = $2 AND status = $3 FOR UPDATE',
      [id, livraison_id, status]
    );
    if (!ajout) { await client.query('ROLLBACK'); return { error: 'Demande introuvable ou déjà traitée.' }; }

    const error = await step(client, livraison);
    if (error) { await client.query('ROLLBACK'); return { error }; }

    await client.query('COMMIT');
    return { ajout: await findById(id) };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** The Super Admin agrees: the commercial must now confirm. No stock moves. */
function approve(id, livraison_id, user_id) {
  return decide(id, livraison_id, 'EN_ATTENTE', async (client, livraison) => {
    if (livraison.status !== 'EN_COURS') return 'Cette livraison n\'est plus en cours : l\'ajout ne peut pas être approuvé.';

    const { rows: items } = await client.query(
      `SELECT i.product_id, i.quantity, p.name, p.is_active, COALESCE(ds.quantity, 0) AS available
       FROM livraison_ajout_items i
       JOIN products p ON p.id = i.product_id
       LEFT JOIN depot_stock ds ON ds.product_id = i.product_id
       WHERE i.ajout_id = $1`, [id]
    );
    for (const item of items) {
      const error = itemError(item, item);
      if (error) return error;
    }

    await client.query(
      `UPDATE livraison_ajouts SET status = 'A_RECEVOIR', approved_by = $2, approved_at = NOW() WHERE id = $1`,
      [id, user_id]
    );
    return null;
  });
}

/** The commercial has the products: stock leaves the depot and joins the load. */
function receive(id, livraison_id, commercial_id) {
  return decide(id, livraison_id, 'A_RECEVOIR', async (client, livraison) => {
    if (livraison.commercial_id !== commercial_id) return 'Cette livraison ne vous est pas assignée.';
    if (livraison.status !== 'EN_COURS') return 'Cette livraison n\'est pas en cours : l\'ajout ne peut pas être confirmé.';
    return apply(client, id, livraison_id, commercial_id);
  });
}

async function markRefused(client, id, user_id, note) {
  await client.query(
    `UPDATE livraison_ajouts SET status = 'REFUSE', decided_by = $2, decided_at = NOW(), decision_note = $3 WHERE id = $1`,
    [id, user_id, note || null]
  );
  return null;
}

/** The commercial did not get these products. */
function decline(id, livraison_id, commercial_id, note) {
  return decide(id, livraison_id, 'A_RECEVOIR', async (client, livraison) => {
    if (livraison.commercial_id !== commercial_id) return 'Cette livraison ne vous est pas assignée.';
    return markRefused(client, id, commercial_id, note);
  });
}

/** The Super Admin refuses a request, or cancels one the commercial has not confirmed yet. */
async function refuse(id, livraison_id, user_id, note) {
  const { rows } = await pool.query('SELECT status FROM livraison_ajouts WHERE id = $1', [id]);
  const status = rows[0]?.status === 'A_RECEVOIR' ? 'A_RECEVOIR' : 'EN_ATTENTE';
  return decide(id, livraison_id, status, (client) => markRefused(client, id, user_id, note));
}

/** Error when products still wait for the commercial, who must settle them before ending the livraison. */
async function awaitingReceiptError(client, livraison_id) {
  const { rowCount } = await client.query(
    `SELECT 1 FROM livraison_ajouts WHERE livraison_id = $1 AND status = 'A_RECEVOIR'`, [livraison_id]
  );
  return rowCount > 0 ? 'Des produits ajoutés attendent votre confirmation. Confirmez ou refusez leur réception d\'abord.' : null;
}

const SELECT_AJOUTS = `
  SELECT a.*, r.full_name AS requested_by_name, ap.full_name AS approved_by_name, d.full_name AS decided_by_name,
         (SELECT json_agg(json_build_object(
                   'product_id', i.product_id,
                   'product_name', p.name,
                   'quantity', i.quantity,
                   'prix_ttc', COALESCE(li.prix_ttc, p.selling_price_ttc)
                 ) ORDER BY p.name)
          FROM livraison_ajout_items i
          JOIN products p ON p.id = i.product_id
          LEFT JOIN livraison_items li ON li.livraison_id = a.livraison_id AND li.product_id = i.product_id
          WHERE i.ajout_id = a.id) AS items
  FROM livraison_ajouts a
  JOIN users r ON r.id = a.requested_by
  LEFT JOIN users ap ON ap.id = a.approved_by
  LEFT JOIN users d ON d.id = a.decided_by`;

async function findById(id) {
  const { rows } = await pool.query(`${SELECT_AJOUTS} WHERE a.id = $1`, [id]);
  return rows[0] || null;
}

async function findByLivraison(livraison_id) {
  const { rows } = await pool.query(
    `${SELECT_AJOUTS} WHERE a.livraison_id = $1 ORDER BY a.requested_at DESC`, [livraison_id]
  );
  return rows;
}

module.exports = { create, approve, receive, decline, refuse, awaitingReceiptError, findByLivraison };
