const pool = require('../db/pool');

/**
 * Ask to add products to a livraison on the road. Nothing moves until the
 * Super Admin confirms, unless confirmed is set: they are adding them directly.
 */
async function create(livraison_id, requested_by, items, reason, { confirmed = false } = {}) {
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
      `SELECT id FROM livraison_ajouts WHERE livraison_id = $1 AND status = 'EN_ATTENTE'`, [livraison_id]
    );
    if (pending.length > 0) {
      await client.query('ROLLBACK');
      return { error: 'Une demande d\'ajout est déjà en attente pour cette livraison.' };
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
      `INSERT INTO livraison_ajouts (livraison_id, requested_by, reason) VALUES ($1, $2, $3) RETURNING *`,
      [livraison_id, requested_by, reason || null]
    );
    for (const item of items) {
      await client.query(
        'INSERT INTO livraison_ajout_items (ajout_id, product_id, quantity) VALUES ($1, $2, $3)',
        [ajout.id, item.product_id, item.quantity]
      );
    }
    if (confirmed) {
      const error = await apply(client, ajout.id, livraison_id, requested_by);
      if (error) { await client.query('ROLLBACK'); return { error }; }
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

async function confirm(id, livraison_id, user_id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: livRows } = await client.query(
      'SELECT status FROM livraisons WHERE id = $1 FOR UPDATE', [livraison_id]
    );
    if (livRows.length === 0) { await client.query('ROLLBACK'); return { error: 'Livraison introuvable.' }; }

    const { rows: [ajout] } = await client.query(
      `SELECT * FROM livraison_ajouts WHERE id = $1 AND livraison_id = $2 AND status = 'EN_ATTENTE' FOR UPDATE`,
      [id, livraison_id]
    );
    if (!ajout) { await client.query('ROLLBACK'); return { error: 'Demande introuvable ou déjà traitée.' }; }
    if (livRows[0].status !== 'EN_COURS') {
      await client.query('ROLLBACK');
      return { error: 'Cette livraison n\'est plus en cours : l\'ajout ne peut pas être confirmé.' };
    }

    const error = await apply(client, id, livraison_id, user_id);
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

async function refuse(id, livraison_id, user_id, note) {
  const { rows } = await pool.query(
    `UPDATE livraison_ajouts
     SET status = 'REFUSE', decided_by = $3, decided_at = NOW(), decision_note = $4
     WHERE id = $1 AND livraison_id = $2 AND status = 'EN_ATTENTE'
     RETURNING id`,
    [id, livraison_id, user_id, note || null]
  );
  if (rows.length === 0) return { error: 'Demande introuvable ou déjà traitée.' };
  return { ajout: await findById(id) };
}

const SELECT_AJOUTS = `
  SELECT a.*, r.full_name AS requested_by_name, d.full_name AS decided_by_name,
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

module.exports = { create, confirm, refuse, findByLivraison };
