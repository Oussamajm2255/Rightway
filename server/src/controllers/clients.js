const { validationResult } = require('express-validator');
const pool = require('../db/pool');
const clientModel = require('../models/client');
const visitModel = require('../models/clientVisit');
const { normalizeCode } = require('../validators/client');
const { verifyPassword } = require('../utils/password');

const PAGE_SIZE = 50;

/**
 * GET /api/clients
 * Query: ?search=epicerie&commercial_id=...&page=2
 * A commercial only sees the stores they registered.
 */
async function listClients(req, res) {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    const { search, page } = req.query;
    const commercial_id = req.user.role === 'COMMERCIAL' ? req.user.id : req.query.commercial_id;
    const { clients, total } = await clientModel.findPage({
      commercial_id, search, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE,
    });
    res.json({ clients, total, page, page_size: PAGE_SIZE });
  } catch (err) {
    console.error('listClients error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/**
 * GET /api/clients/tickets/:code
 * Tells the commercial right after the scan whether they can use this ticket.
 */
async function checkTicket(req, res) {
  try {
    const refused = await clientModel.ticketError(normalizeCode(req.params.code), req.user.id);
    if (refused) return res.status(refused.status).json({ error: refused.error });
    res.json({ available: true });
  } catch (err) {
    console.error('checkTicket error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/**
 * POST /api/clients
 */
async function createClient(req, res) {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    const {
      name, address, barcode, latitude, longitude, location_accuracy, photo_outside, photo_inside,
    } = req.body;
    const result = await clientModel.create({
      name, address, barcode, latitude, longitude, location_accuracy, photo_outside, photo_inside,
      commercial_id: req.user.id,
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(201).json({ client: result.client });
  } catch (err) {
    console.error('createClient error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/**
 * GET /api/clients/:id/photos/:kind (outside or inside)
 * A commercial only sees the photos of their own stores.
 */
async function getClientPhoto(req, res) {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    const { id, kind } = req.params;
    const commercial_id = req.user.role === 'COMMERCIAL' ? req.user.id : null;
    const image = await clientModel.findPhoto({ id, kind, commercial_id });
    if (!image) return res.status(404).json({ error: 'Photo introuvable.' });
    // no-cache: the browser keeps it but checks access again before each use
    res.set('Cache-Control', 'private, no-cache').type('jpeg').send(image);
  } catch (err) {
    console.error('getClientPhoto error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/**
 * POST /api/clients/:id/delete
 * Body: { password }. Deletes the store for good and frees its ticket.
 */
async function deleteClient(req, res) {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    const { rows: [user] } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!(await verifyPassword(req.body.password, user.password_hash))) {
      return res.status(400).json({ error: 'Mot de passe incorrect.' });
    }
    const client = await clientModel.remove(req.params.id);
    if (!client) return res.status(404).json({ error: 'Ce client n\'existe plus.' });
    res.json({ client });
  } catch (err) {
    console.error('deleteClient error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/**
 * GET /api/clients/tickets/:code/store
 * The store behind a scanned ticket; client is null when the ticket is not used yet.
 */
async function getStoreByTicket(req, res) {
  try {
    const { refused, client } = await clientModel.findByTicket(normalizeCode(req.params.code), req.user.id);
    if (refused) return res.status(refused.status).json({ error: refused.error });
    res.json({ client });
  } catch (err) {
    console.error('getStoreByTicket error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/**
 * POST /api/clients/visits
 */
async function recordVisit(req, res) {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    const { barcode, latitude, longitude, location_accuracy } = req.body;
    const result = await visitModel.record({
      barcode, latitude, longitude, location_accuracy, commercial_id: req.user.id,
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(result.repeated ? 200 : 201).json(result);
  } catch (err) {
    console.error('recordVisit error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/**
 * GET /api/clients/visits
 * Query: ?date=2026-12-23&commercial_id=...&page=2
 * A commercial only sees their own visits.
 */
async function listVisits(req, res) {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    const { date, page } = req.query;
    const commercial_id = req.user.role === 'COMMERCIAL' ? req.user.id : req.query.commercial_id;
    const { visits, total } = await visitModel.findDay({
      date, commercial_id, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE,
    });
    res.json({ visits, total, page, page_size: PAGE_SIZE });
  } catch (err) {
    console.error('listVisits error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

module.exports = {
  listClients, checkTicket, createClient, getClientPhoto, deleteClient, getStoreByTicket, recordVisit, listVisits,
};
