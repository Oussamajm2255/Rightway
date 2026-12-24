const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const { signDownloadToken } = require('../utils/jwt');
const pool = require('../db/pool');
const {
  createLivraison,
  listLivraisons,
  getLivraison,
  confirmSortie,
  getSales,
  recordSale,
  syncOfflineSales,
  terminerLivraison,
  confirmerRetour,
  downloadBonSortiePDF,
  downloadBonRetourPDF,
  downloadDossierPDF,
  getDossier,
  archiveLivraison,
  demanderAnnulation,
  confirmerAnnulation,
  demanderReouverture,
  confirmerReouverture,
  demanderRetourCreation,
  confirmerRetourCreation,
  reprendreLivraison,
  modifierProduits,
  demanderRetourEnCours,
  confirmerRetourEnCours,
  demanderAjout,
  confirmerAjout,
  refuserAjout, recevoirAjout, declinerAjout,
  declarerAvance,
  getAvances,
  accepterAvance,
  refuserAvance,
  modifierAvancePaiement,
  realtimeData,
  declarerEcart,
  listEcarts,
  confirmerEcart,
  requestPaymentEcart,
  confirmPaymentEcart,
  getDistributionList,
} = require('../controllers/livraisons');

router.use(authenticate);

// Validate download token scope: dtokens are bound to a specific livraison ID
function ensureDownloadTokenScope(req, res, next) {
  if (req.downloadTokenLivraisonId && req.downloadTokenLivraisonId !== req.params.id) {
    return res.status(403).json({ error: 'Token de téléchargement invalide pour cette livraison.' });
  }
  next();
}

// Ownership guard: restricts per-livraison access by role.
//  - Download tokens are their own auth mechanism (scope-checked separately)
//  - SUPER_ADMIN, DIRECTEUR_COMMERCIAL and MAGASINIER: unrestricted
//  - COMMERCIAL: only their own livraisons
async function requireLivraisonOwnership(req, res, next) {
  if (req.downloadTokenLivraisonId) return next();
  const role = req.user.role;
  if (role === 'SUPER_ADMIN' || role === 'DIRECTEUR_COMMERCIAL') return next();
  try {
    const { rows } = await pool.query(
      'SELECT commercial_id, status, created_at FROM livraisons WHERE id = $1',
      [req.params.id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Livraison introuvable.' });
    }
    if (role === 'COMMERCIAL') {
      if (rows[0].commercial_id !== req.user.id) return res.status(403).json({ error: 'Accès refusé.' });
      return next();
    }
    return next();
  } catch (err) {
    console.error('requireLivraisonOwnership error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

router.post('/', authorize('SUPER_ADMIN', 'MAGASINIER'), createLivraison);
router.get('/', listLivraisons);

// Distribution analytics. Must be before /:id to avoid route collision.
router.get('/distribution', authorize('SUPER_ADMIN', 'DIRECTEUR_COMMERCIAL', 'MAGASINIER'), getDistributionList);

router.get('/:id', requireLivraisonOwnership, getLivraison);
router.put('/:id/confirm-sortie', authorize('COMMERCIAL'), confirmSortie);

// Archive (SUPER_ADMIN only)
router.put('/:id/archive', authorize('SUPER_ADMIN'), archiveLivraison);

// Annulation flow: commercial requests → Super Admin confirms
router.put('/:id/demander-annulation', authorize('COMMERCIAL'), demanderAnnulation);
router.put('/:id/confirmer-annulation', authorize('SUPER_ADMIN'), confirmerAnnulation);

// Reopen flow: commercial requests → directeur confirms (Cloture → EN_COURS)
router.post('/:id/demander-reouverture', authorize('COMMERCIAL'), demanderReouverture);
router.put('/:id/confirmer-reouverture', authorize('SUPER_ADMIN', 'DIRECTEUR_COMMERCIAL', 'MAGASINIER'), confirmerReouverture);

// Retour creation flow: commercial requests → Super Admin confirms (EN_COURS → CONFIRME),
// the load is edited, then the commercial resumes (CONFIRME → EN_COURS)
router.put('/:id/demander-retour-creation', authorize('COMMERCIAL'), demanderRetourCreation);
router.put('/:id/confirmer-retour-creation', authorize('SUPER_ADMIN'), confirmerRetourCreation);
router.put('/:id/items', authorize('SUPER_ADMIN', 'MAGASINIER'), modifierProduits);
router.put('/:id/reprendre', authorize('COMMERCIAL'), reprendreLivraison);

// Retour en cours flow: commercial requests → admin confirms (EN_RETOUR → EN_COURS)
router.put('/:id/demander-retour-en-cours', authorize('COMMERCIAL'), demanderRetourEnCours);
router.put('/:id/confirmer-retour-en-cours', authorize('SUPER_ADMIN', 'DIRECTEUR_COMMERCIAL', 'MAGASINIER'), confirmerRetourEnCours);

// Products added on the road: Magasinier asks → Super Admin approves →
// Commercial confirms. A Super Admin's own addition goes straight to the commercial.
router.post('/:id/ajouts', authorize('SUPER_ADMIN', 'MAGASINIER'), demanderAjout);
router.put('/:id/ajouts/:ajoutId/confirmer', authorize('SUPER_ADMIN'), confirmerAjout);
router.put('/:id/ajouts/:ajoutId/refuser', authorize('SUPER_ADMIN'), refuserAjout);
router.put('/:id/ajouts/:ajoutId/recevoir', authorize('COMMERCIAL'), recevoirAjout);
router.put('/:id/ajouts/:ajoutId/decliner', authorize('COMMERCIAL'), declinerAjout);

// Avances (advance payments during EN_COURS)
router.post('/:id/avances', authorize('COMMERCIAL'), declarerAvance);
router.get('/:id/avances', authorize('SUPER_ADMIN', 'DIRECTEUR_COMMERCIAL', 'MAGASINIER', 'COMMERCIAL'), requireLivraisonOwnership, getAvances);
router.put('/:id/avances/:avanceId/accepter', authorize('SUPER_ADMIN'), accepterAvance);
router.put('/:id/avances/:avanceId/refuser', authorize('SUPER_ADMIN'), refuserAvance);
router.put('/:id/avances/:avanceId/mode-paiement', authorize('SUPER_ADMIN'), modifierAvancePaiement);

// Ecarts (discrepancy declarations)
router.post('/:id/ecarts', authorize('SUPER_ADMIN'), declarerEcart);
router.get('/:id/ecarts', authorize('SUPER_ADMIN', 'DIRECTEUR_COMMERCIAL', 'MAGASINIER', 'COMMERCIAL'), requireLivraisonOwnership, listEcarts);
router.post('/:id/ecarts/:ecartId/confirm', authorize('COMMERCIAL'), confirmerEcart);
router.post('/:id/ecarts/:ecartId/request-payment', authorize('COMMERCIAL'), requestPaymentEcart);
router.post('/:id/ecarts/:ecartId/confirm-payment', authorize('SUPER_ADMIN'), confirmPaymentEcart);

// Real-time monitoring route
router.get('/:id/realtime', authorize('SUPER_ADMIN', 'DIRECTEUR_COMMERCIAL', 'MAGASINIER', 'COMMERCIAL'), requireLivraisonOwnership, realtimeData);

// Sales routes
router.get('/:id/sales', authorize('COMMERCIAL'), getSales);
router.post('/:id/sales', authorize('COMMERCIAL'), recordSale);
router.post('/:id/sales/sync', authorize('COMMERCIAL'), syncOfflineSales);

// End & Retour routes
router.put('/:id/terminer', authorize('COMMERCIAL'), terminerLivraison);
router.put('/:id/confirmer-retour', authorize('SUPER_ADMIN', 'DIRECTEUR_COMMERCIAL', 'MAGASINIER', 'COMMERCIAL'), confirmerRetour);

// PDF routes — ownership + download token scope must match the requested livraison
router.get('/:id/bon-sortie/pdf', requireLivraisonOwnership, ensureDownloadTokenScope, downloadBonSortiePDF);
router.get('/:id/bon-retour/pdf', requireLivraisonOwnership, ensureDownloadTokenScope, downloadBonRetourPDF);
router.get('/:id/dossier/pdf', requireLivraisonOwnership, ensureDownloadTokenScope, downloadDossierPDF);
router.get('/:id/dossier', requireLivraisonOwnership, ensureDownloadTokenScope, getDossier);

// PDF download token — generates short-lived token for window.open() PDFs
router.get('/:id/pdf-token', authenticate, (req, res) => {
  const livraisonId = req.params.id;
  const token = signDownloadToken(req.user.id, livraisonId);
  res.json({ token });
});

module.exports = router;
