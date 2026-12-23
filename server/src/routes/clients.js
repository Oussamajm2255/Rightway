const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const {
  createClientRules, photoOfClientRules, listClientsRules, deleteClientRules, recordVisitRules, listVisitsRules,
} = require('../validators/client');
const {
  listClients, checkTicket, createClient, getClientPhoto, deleteClient, getStoreByTicket, recordVisit, listVisits,
} = require('../controllers/clients');

router.use(authenticate);

// GET /api/clients — every store for the SUPER_ADMIN, their own for a COMMERCIAL
router.get('/', authorize('SUPER_ADMIN', 'COMMERCIAL'), listClientsRules, listClients);

// GET /api/clients/tickets/:code
router.get('/tickets/:code', authorize('COMMERCIAL'), checkTicket);

// GET /api/clients/tickets/:code/store
router.get('/tickets/:code/store', authorize('COMMERCIAL'), getStoreByTicket);

// GET /api/clients/visits — one day of visits, every commercial's for the SUPER_ADMIN
router.get('/visits', authorize('SUPER_ADMIN', 'COMMERCIAL'), listVisitsRules, listVisits);

// POST /api/clients/visits
router.post('/visits', authorize('COMMERCIAL'), recordVisitRules, recordVisit);

// POST /api/clients
router.post('/', authorize('COMMERCIAL'), createClientRules, createClient);

// GET /api/clients/:id/photos/:kind — outside or inside, as a JPEG
router.get('/:id/photos/:kind', authorize('SUPER_ADMIN', 'COMMERCIAL'), photoOfClientRules, getClientPhoto);

// POST /api/clients/:id/delete — asks for the password, like prélèvements
router.post('/:id/delete', authorize('SUPER_ADMIN'), deleteClientRules, deleteClient);

module.exports = router;
