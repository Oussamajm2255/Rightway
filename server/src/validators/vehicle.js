const { body, param, query } = require('express-validator');

const vehicleRule = param('id').isInt({ min: 1, max: 2147483647 }).withMessage('Véhicule invalide.').toInt();
const dayRule = query('date', 'Date invalide.').isString().isDate({ format: 'YYYY-MM-DD', strictMode: true });

const listRules = [query('since', 'Version invalide.').optional().isString().isInt({ min: 0 }).toInt()];
const routeRules = [vehicleRule, dayRule];
const eventsRules = [dayRule];
const setDriverRules = [
  vehicleRule,
  body('driver_id').optional({ values: 'null' }).isUUID().withMessage('Conducteur invalide.'),
];

module.exports = { listRules, routeRules, eventsRules, setDriverRules };
