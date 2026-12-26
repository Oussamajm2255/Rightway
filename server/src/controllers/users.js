const { validationResult } = require('express-validator');
const pool = require('../db/pool');
const userModel = require('../models/user');
const { hashPassword, verifyPassword } = require('../utils/password');
const { revokeAllUserTokens } = require('../utils/refreshToken');

/**
 * GET /api/users
 * Query: ?role=ADMIN&is_active=true&search=smir
 */
async function listUsers(req, res) {
  try {
    const { role, is_active, search } = req.query;
    const users = await userModel.findAll({ role, is_active, search });
    // Remove password_hash from all responses
    res.json({ users });
  } catch (err) {
    console.error('listUsers error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/**
 * GET /api/users/:id
 */
async function getUser(req, res) {
  try {
    const user = await userModel.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ error: 'Utilisateur introuvable.' });
    }
    res.json({ user });
  } catch (err) {
    console.error('getUser error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/**
 * POST /api/users
 * Create Admin or Commercial (Super Admin only — enforced by route middleware)
 */
async function createUser(req, res) {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }

    const { full_name, email, password, role, phone, vehicle_name, vehicle_plate, remuneration_type, salary_amount } = req.body;

    // Check email uniqueness
    const existing = await userModel.findByEmail(email);
    if (existing) {
      return res.status(409).json({ error: 'Un utilisateur avec cet email existe déjà.' });
    }

    const password_hash = await hashPassword(password);
    
    // Remuneration (commission vs salary) applies to personnel roles —
    // COMMERCIAL, MAGASINIER, and DIRECTEUR_COMMERCIAL.
    const isPersonnel = role === 'COMMERCIAL' || role === 'MAGASINIER' || role === 'DIRECTEUR_COMMERCIAL';
    let resolvedRemuneration = remuneration_type;
    let resolvedSalary = salary_amount;
    if (!isPersonnel) {
      resolvedRemuneration = null;
      resolvedSalary = 0;
    } else {
      resolvedRemuneration = remuneration_type || 'COMMISSION';
      if (resolvedRemuneration === 'COMMISSION') {
        resolvedSalary = 0;
      }
    }

    const user = await userModel.create({
      full_name,
      email,
      password_hash,
      role,
      phone: phone || null,
      vehicle_name: vehicle_name || null,
      vehicle_plate: vehicle_plate || null,
      remuneration_type: resolvedRemuneration,
      salary_amount: resolvedSalary || 0
    });

    res.status(201).json({ user });
  } catch (err) {
    console.error('createUser error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/**
 * PUT /api/users/:id
 * Edit user
 */
async function updateUser(req, res) {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }

    const { id } = req.params;
    const targetUser = await userModel.findById(id);
    if (!targetUser) {
      return res.status(404).json({ error: 'Utilisateur introuvable.' });
    }

    // Prevent modifying SUPER_ADMIN
    if (targetUser.role === 'SUPER_ADMIN' && req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ error: 'Vous ne pouvez pas modifier le Super Admin.' });
    }

    // If email is being changed, check uniqueness
    if (req.body.email && req.body.email !== targetUser.email) {
      const existing = await userModel.findByEmail(req.body.email);
      if (existing) {
        return res.status(409).json({ error: 'Un utilisateur avec cet email existe déjà.' });
      }
    }

    // Their own change goes through /auth/password, which asks for the current one
    if (req.body.password && targetUser.role === 'SUPER_ADMIN') {
      return res.status(403).json({ error: 'Le mot de passe du Super Admin ne peut pas être forcé.' });
    }

    if (req.body.role !== undefined && req.body.role !== targetUser.role) {
      if (targetUser.role === 'SUPER_ADMIN') {
        return res.status(403).json({ error: 'Le rôle du Super Admin ne peut pas être modifié.' });
      }
      // Only a COMMERCIAL can finish these livraisons: they would stay stuck otherwise
      if (targetUser.role === 'COMMERCIAL') {
        const { rows } = await pool.query(
          `SELECT COUNT(*)::INT AS count FROM livraisons
           WHERE commercial_id = $1 AND is_archived = false AND status NOT IN ('CLOTURE', 'ANNULE')`,
          [id]
        );
        if (rows[0].count > 0) {
          return res.status(400).json({ error: `Ce commercial a ${rows[0].count} livraison(s) non terminée(s). Clôturez-les avant de changer son rôle.` });
        }
      }
    }

    const fields = {};
    if (req.body.full_name !== undefined) fields.full_name = req.body.full_name;
    if (req.body.email !== undefined) fields.email = req.body.email;
    if (req.body.phone !== undefined) fields.phone = req.body.phone;
    if (req.body.vehicle_name !== undefined) fields.vehicle_name = req.body.vehicle_name;
    if (req.body.vehicle_plate !== undefined) fields.vehicle_plate = req.body.vehicle_plate;
    if (req.body.role !== undefined) fields.role = req.body.role;
    if (req.body.is_active !== undefined) fields.is_active = req.body.is_active;
    if (req.body.remuneration_type !== undefined) fields.remuneration_type = req.body.remuneration_type;
    
    if (req.body.salary_amount !== undefined) {
      fields.salary_amount = req.body.salary_amount;
    }
    
    // If the user is changed to COMMISSION, force salary_amount to 0
    if (fields.remuneration_type === 'COMMISSION' || (!fields.remuneration_type && targetUser.remuneration_type === 'COMMISSION')) {
      fields.salary_amount = 0;
    }

    // If role changed, adjust remuneration defaults for personnel roles
    if (fields.role) {
      const isPersonnel = fields.role === 'COMMERCIAL' || fields.role === 'MAGASINIER' || fields.role === 'DIRECTEUR_COMMERCIAL';
      if (isPersonnel && !fields.remuneration_type) {
        // Switched to personnel role without specifying remuneration — keep existing or default to COMMISSION
        fields.remuneration_type = targetUser.remuneration_type || 'COMMISSION';
        if (fields.remuneration_type === 'COMMISSION' && fields.salary_amount === undefined) {
          fields.salary_amount = 0;
        }
      } else if (!isPersonnel) {
        // Switched away from personnel — clear remuneration fields
        fields.remuneration_type = null;
        fields.salary_amount = 0;
      }
    }

    const updated = await userModel.update(id, fields);

    const password_changed = !!req.body.password;
    if (password_changed) {
      await userModel.setPassword(id, await hashPassword(req.body.password));
      await revokeAllUserTokens(id);
    }

    res.json({ user: updated, password_changed });
  } catch (err) {
    console.error('updateUser error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/** Verify the requesting user's own password. */
async function isOwnPassword(req) {
  const { rows } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  return verifyPassword(req.body.password, rows[0].password_hash);
}

/**
 * PUT /api/users/:id/deactivate
 * Soft-deactivate with password confirmation
 */
async function deactivateUser(req, res) {
  try {
    if (!req.body.password) {
      return res.status(400).json({ error: 'Votre mot de passe est requis pour désactiver un utilisateur.' });
    }
    if (!(await isOwnPassword(req))) {
      return res.status(400).json({ error: 'Mot de passe incorrect.' });
    }

    const { id } = req.params;
    const targetUser = await userModel.findById(id);
    if (!targetUser) {
      return res.status(404).json({ error: 'Utilisateur introuvable.' });
    }

    if (targetUser.role === 'SUPER_ADMIN') {
      return res.status(403).json({ error: 'Le Super Admin ne peut pas être désactivé.' });
    }

    if (targetUser.id === req.user.id) {
      return res.status(400).json({ error: 'Vous ne pouvez pas désactiver votre propre compte.' });
    }

    const deactivated = await userModel.deactivate(id);
    res.json({ user: deactivated, message: 'Utilisateur désactivé avec succès.' });
  } catch (err) {
    console.error('deactivateUser error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/**
 * PUT /api/users/:id/reactivate
 * Reopen a deactivated account with password confirmation. Sessions left on old devices do not come back.
 */
async function reactivateUser(req, res) {
  try {
    if (!req.body.password) {
      return res.status(400).json({ error: 'Votre mot de passe est requis pour réactiver un utilisateur.' });
    }
    if (!(await isOwnPassword(req))) {
      return res.status(400).json({ error: 'Mot de passe incorrect.' });
    }

    const { id } = req.params;
    const targetUser = await userModel.findById(id);
    if (targetUser?.is_active) {
      return res.status(400).json({ error: 'Ce compte est déjà actif.' });
    }

    if (targetUser) await revokeAllUserTokens(id);
    const reactivated = targetUser && await userModel.reactivate(id);
    if (!reactivated) {
      return res.status(404).json({ error: 'Utilisateur introuvable.' });
    }
    res.json({ user: reactivated, message: 'Utilisateur réactivé avec succès.' });
  } catch (err) {
    console.error('reactivateUser error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/**
 * GET /api/users/commercials
 * Returns active personnel (COMMERCIAL + DIRECTEUR_COMMERCIAL + MAGASINIER).
 * Used by: prélèvement commercial dropdown, charges fixes, livraison assignment.
 */
async function listCommercials(req, res) {
  try {
    const users = await userModel.findActivePersonnel();
    res.json({ users });
  } catch (err) {
    console.error('listCommercials error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/**
 * GET /api/users/me/tracking
 * Returns the current user's location tracking preference.
 * Accessible by any authenticated user (all roles).
 */
async function getTrackingSettings(req, res) {
  try {
    const { rows } = await pool.query(
      'SELECT location_tracking_enabled FROM users WHERE id = $1',
      [req.user.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Utilisateur introuvable' });

    // Company-wide forced tracking (SUPER_ADMIN switch) overrides a
    // commercial's personal toggle — they signed consent to allow GPS use.
    const { rows: gs } = await pool.query(
      'SELECT force_location_tracking FROM global_settings WHERE id = 1'
    );
    const forced = req.user.role === 'COMMERCIAL' && gs[0]?.force_location_tracking === true;
    const enabled = forced || rows[0].location_tracking_enabled === true;

    res.json({ location_tracking_enabled: enabled, forced });
  } catch (err) {
    console.error('getTrackingSettings error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/**
 * PUT /api/users/me/tracking
 * Toggle the current user's location tracking on/off.
 * Only COMMERCIAL users can enable tracking.
 */
async function updateTrackingSettings(req, res) {
  const { enabled } = req.body;

  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'Le champ "enabled" (boolean) est obligatoire' });
  }

  // Only COMMERCIAL role can enable tracking
  if (enabled && req.user.role !== 'COMMERCIAL') {
    return res.status(403).json({ error: 'Seuls les commerciaux peuvent activer le suivi de localisation' });
  }

  try {
    await pool.query(
      'UPDATE users SET location_tracking_enabled = $1 WHERE id = $2',
      [enabled, req.user.id]
    );

    // If disabling, clear their stored location for privacy
    if (!enabled) {
      await pool.query('DELETE FROM commercial_locations WHERE user_id = $1', [req.user.id]);
    }

    res.json({ location_tracking_enabled: enabled });
  } catch (err) {
    console.error('updateTrackingSettings error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

module.exports = { listUsers, getUser, createUser, updateUser, deactivateUser, reactivateUser, listCommercials, getTrackingSettings, updateTrackingSettings };
