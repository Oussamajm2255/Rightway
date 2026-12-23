const { body, param, query } = require('express-validator');

const normalizeCode = (value) => String(value ?? '').replace(/\s+/g, '').toUpperCase();

const barcodeRule = body('barcode')
  .customSanitizer(normalizeCode)
  .notEmpty().withMessage('Le code-barres du ticket est requis.')
  .isLength({ max: 20 }).withMessage('Code-barres invalide.');

const locationRules = [
  body(['latitude', 'longitude'])
    .exists({ values: 'falsy' }).withMessage('La localisation du magasin est requise.')
    .bail(),
  body('latitude').isFloat({ min: 30, max: 38 }).withMessage('Coordonnées hors des limites de la Tunisie.').toFloat(),
  body('longitude').isFloat({ min: 7, max: 12 }).withMessage('Coordonnées hors des limites de la Tunisie.').toFloat(),
  body('location_accuracy')
    .optional({ values: 'null' })
    .isFloat({ min: 0, max: 1000000 }).withMessage('Précision de la localisation invalide.')
    .customSanitizer((value) => Math.round(Number(value))),
];

const commercialFilter = query('commercial_id').optional({ values: 'falsy' }).isUUID().withMessage('Commercial invalide.');
const pageRule = query('page').default(1).isInt({ min: 1, max: 100000 }).withMessage('Page invalide.').toInt();

const createClientRules = [
  body('name')
    .isString().withMessage('Le nom du magasin est requis.')
    .trim()
    .isLength({ min: 2, max: 150 }).withMessage('Le nom du magasin doit comporter entre 2 et 150 caractères.'),
  body('address')
    .isString().withMessage('L\'adresse est requise.')
    .trim()
    .isLength({ min: 3, max: 255 }).withMessage('L\'adresse doit comporter entre 3 et 255 caractères.'),
  barcodeRule,
  ...locationRules,
];

const listClientsRules = [
  commercialFilter,
  query('search').optional().isString().withMessage('Recherche invalide.').trim(),
  pageRule,
];

const deleteClientRules = [
  param('id').isInt({ min: 1, max: 2147483647 }).withMessage('Client invalide.').toInt(),
  body('password', 'Votre mot de passe est requis pour supprimer un client.').isString().notEmpty(),
];

const recordVisitRules = [barcodeRule, ...locationRules];

const listVisitsRules = [
  query('date', 'Date invalide.').isString().isDate({ format: 'YYYY-MM-DD', strictMode: true }),
  commercialFilter,
  pageRule,
];

module.exports = {
  createClientRules, listClientsRules, deleteClientRules, recordVisitRules, listVisitsRules, normalizeCode,
};
