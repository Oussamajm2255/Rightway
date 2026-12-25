const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const { listRules, routeRules, eventsRules, setDriverRules } = require('../validators/vehicle');
const { listVehicles, listStores, listEvents, getRoute, setDriver } = require('../controllers/vehicles');

router.use(authenticate, authorize('SUPER_ADMIN'));

router.get('/', listRules, listVehicles);
router.get('/stores', listStores);
router.get('/events', eventsRules, listEvents);
router.get('/:id/route', routeRules, getRoute);
router.put('/:id/driver', setDriverRules, setDriver);

module.exports = router;
