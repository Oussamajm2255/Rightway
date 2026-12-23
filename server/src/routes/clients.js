const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const { createClientRules, listClientsRules } = require('../validators/client');
const { listClients, checkTicket, createClient } = require('../controllers/clients');

router.use(authenticate);

// GET /api/clients — every store for the SUPER_ADMIN, their own for a COMMERCIAL
router.get('/', authorize('SUPER_ADMIN', 'COMMERCIAL'), listClientsRules, listClients);

// GET /api/clients/tickets/:code
router.get('/tickets/:code', authorize('COMMERCIAL'), checkTicket);

// POST /api/clients
router.post('/', authorize('COMMERCIAL'), createClientRules, createClient);

module.exports = router;
