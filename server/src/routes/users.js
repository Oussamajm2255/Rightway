const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const { createUserRules, updateUserRules } = require('../validators/user');
const {
  listUsers,
  getUser,
  createUser,
  updateUser,
  deactivateUser,
  reactivateUser,
  listCommercials,
  getTrackingSettings,
  updateTrackingSettings,
} = require('../controllers/users');

// All user routes require authentication; each route sets its own roles
router.use(authenticate);

// GET /api/users/commercials — must be before /:id
// MAGASINIER needs it to assign a livraison; the response has no pay fields
router.get('/commercials', authorize('SUPER_ADMIN', 'MAGASINIER'), listCommercials);

// GET /api/users/me/tracking — current user's tracking preference (all roles)
router.get('/me/tracking', getTrackingSettings);

// PUT /api/users/me/tracking — toggle location tracking (COMMERCIAL only)
router.put('/me/tracking', updateTrackingSettings);

// GET /api/users
router.get('/', authorize('SUPER_ADMIN'), listUsers);

// GET /api/users/:id
router.get('/:id', authorize('SUPER_ADMIN'), getUser);

// POST /api/users
router.post('/', authorize('SUPER_ADMIN'), createUserRules, createUser);

// PUT /api/users/:id
router.put('/:id', authorize('SUPER_ADMIN'), updateUserRules, updateUser);

// PUT /api/users/:id/deactivate (deactivate)
router.put('/:id/deactivate', authorize('SUPER_ADMIN'), deactivateUser);

// PUT /api/users/:id/reactivate
router.put('/:id/reactivate', authorize('SUPER_ADMIN'), reactivateUser);

module.exports = router;
