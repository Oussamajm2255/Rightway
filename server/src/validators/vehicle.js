const { body, param, query } = require('express-validator');

const vehicleRule = param('id').isInt({ min: 1, max: 2147483647 }).withMessage('Véhicule invalide.').toInt();
const dayRule = query('date', 'Date invalide.').isString().isDate({ format: 'YYYY-MM-DD', strictMode: true });

const routeRules = [vehicleRule, dayRule];
const eventsRules = [dayRule];
const setDriverRules = [
  vehicleRule,
  body('driver_id').optional({ values: 'null' }).isUUID().withMessage('Conducteur invalide.'),
];

module.exports = { routeRules, eventsRules, setDriverRules };
