const { authorize } = require('./auth');
const { signDownloadToken } = require('../utils/jwt');
const pool = require('../db/pool');

const REPORT_TOKEN_SCOPE = 'report';

function getReportToken(req, res) {
  res.json({ token: signDownloadToken(req.user.id, REPORT_TOKEN_SCOPE) });
}

// Reports open in a new tab with a download token, which carries no role: only a
// token minted for reports is accepted here, and the role is read from the database.
function authorizeReport(...roles) {
  const checkRole = authorize(...roles);
  return async (req, res, next) => {
    try {
      if (req.downloadTokenLivraisonId !== undefined) {
        if (req.downloadTokenLivraisonId !== REPORT_TOKEN_SCOPE) {
          return res.status(403).json({ error: 'Token de téléchargement invalide pour ce rapport.' });
        }
        const { rows } = await pool.query('SELECT full_name, role, is_active FROM users WHERE id = $1', [req.user.id]);
        if (rows.length === 0 || !rows[0].is_active) return res.status(403).json({ error: 'Accès refusé.' });
        req.user = { id: req.user.id, full_name: rows[0].full_name, role: rows[0].role };
      }
      checkRole(req, res, next);
    } catch (err) {
      console.error('authorizeReport error:', err);
      res.status(500).json({ error: 'Erreur interne du serveur' });
    }
  };
}

module.exports = { authorizeReport, getReportToken };
