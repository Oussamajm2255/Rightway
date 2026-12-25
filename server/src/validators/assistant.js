const { body, param, query } = require('express-validator');
const { LANGUAGES, TOPICS } = require('../services/assistant/prompt');

const conversationRule = param('id').isUUID().withMessage('Conversation invalide.');
const alertRule = param('id').isInt({ min: 1, max: 2147483647 }).withMessage('Message invalide.').toInt();

const searchRules = [query('q', 'Recherche invalide.').optional().isString().trim().isLength({ max: 100 })];
const askRules = [
  body('conversation_id').optional({ values: 'null' }).isUUID().withMessage('Conversation invalide.'),
  body('text', 'Écrivez une question de 4000 caractères au plus.').isString().trim().isLength({ min: 1, max: 4000 }),
  body('deep').optional().isBoolean({ strict: true }).withMessage('Mode invalide.'),
  body('replace_last').optional().isBoolean({ strict: true }).withMessage('Demande invalide.'),
];
const renameRules = [conversationRule, body('title', 'Le titre doit avoir entre 1 et 120 caractères.').isString().trim().isLength({ min: 1, max: 120 })];
const settingsRules = [
  body('language').optional().isIn(Object.keys(LANGUAGES)).withMessage('Langue invalide.'),
  body('alerts').optional().isIn(['ALL', 'IMPORTANT', 'NONE']).withMessage('Choix invalide.'),
  body('budget_usd').optional().isFloat({ min: 1, max: 500 }).withMessage('Le plafond doit être entre 1 et 500 $.').toFloat(),
];
const topicRules = [param('topic').isIn(Object.keys(TOPICS)).withMessage('Sujet invalide.')];

module.exports = { searchRules, askRules, renameRules, settingsRules, topicRules, conversationRules: [conversationRule], alertRules: [alertRule] };
