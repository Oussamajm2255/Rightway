const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const { authorizeReport, getReportToken } = require('../middleware/reportAuth');
const {
  getBenefits,
  getSalesStats,
  downloadBenefitsReport,
  downloadSalesReport,
} = require('../controllers/benefits');

router.use(authenticate);

// GET /api/benefits
router.get('/', authorize('SUPER_ADMIN'), getBenefits);

// GET /api/benefits/sales-stats — sales only, no cost or benefit data
router.get('/sales-stats', authorize('SUPER_ADMIN', 'DIRECTEUR_COMMERCIAL'), getSalesStats);

// PDF reports
router.get('/report-token', authorize('SUPER_ADMIN', 'DIRECTEUR_COMMERCIAL'), getReportToken);
router.get('/report/pdf', authorizeReport('SUPER_ADMIN'), downloadBenefitsReport);
router.get('/sales-stats/report/pdf', authorizeReport('SUPER_ADMIN', 'DIRECTEUR_COMMERCIAL'), downloadSalesReport);

module.exports = router;
