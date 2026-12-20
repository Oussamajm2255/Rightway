import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiPut } from '../lib/api';
import './LivraisonAjouts.css';

const STATUS = {
  EN_ATTENTE: { label: 'En attente', className: 'badge badge-status-pending' },
  CONFIRME: { label: 'Confirmé', className: 'badge badge-ok' },
  REFUSE: { label: 'Refusé', className: 'badge badge-empty' },
};

function formatDT(value) {
  return `${Number(value).toFixed(3)} DT`;
}

function formatDateTime(date) {
  return new Date(date).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function totals(items) {
  return {
    units: items.reduce((sum, i) => sum + i.quantity, 0),
    amount: items.reduce((sum, i) => sum + i.quantity * Number(i.prix_ttc), 0),
  };
}

function ProductList({ items }) {
  const { units, amount } = totals(items);
  return (
    <ul className="ajout-products">
      {items.map((i) => (
        <li key={i.product_id}>
          <span>{i.product_name}</span>
          <b>× {i.quantity}</b>
        </li>
      ))}
      <li className="ajout-products-total">
        <span>{units} unité{units > 1 ? 's' : ''}</span>
        <b>{formatDT(amount)}</b>
      </li>
    </ul>
  );
}

/**
 * Products added to a livraison on the road: the request button, the request
 * waiting for the Super Admin, and the past additions.
 */
export default function LivraisonAjouts({ livraison, role, onUpdate }) {
  const navigate = useNavigate();
  const [dialog, setDialog] = useState(null); // 'confirmer' | 'refuser'
  const [password, setPassword] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const isSuperAdmin = role === 'SUPER_ADMIN';
  const canAdd = isSuperAdmin || role === 'MAGASINIER';
  const isEnCours = livraison.status === 'EN_COURS';
  const ajouts = livraison.ajouts || [];
  const pending = ajouts.find((a) => a.status === 'EN_ATTENTE');
  // Commercials only see what really joined their load
  const history = ajouts.filter((a) => a.status === 'CONFIRME' || (a.status === 'REFUSE' && role !== 'COMMERCIAL'));

  function openDialog(name) {
    setDialog(name);
    setPassword('');
    setNote('');
    setError('');
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (dialog === 'confirmer' && !password) { setError('Mot de passe requis.'); return; }
    setError('');
    setSubmitting(true);
    try {
      const body = dialog === 'confirmer' ? { password } : { note };
      const data = await apiPut(`/livraisons/${livraison.id}/ajouts/${pending.id}/${dialog}`, body);
      setDialog(null);
      onUpdate(data.livraison, data.message);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
      setPassword('');
    }
  }

  return (
    <>
      {canAdd && isEnCours && !pending && (
        <div className="alert-card">
          <div className="alert-icon" style={{ background: 'var(--color-primary)' }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinecap="round">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </div>
          <div className="alert-body">
            <strong>Ajouter des produits</strong>
            <p>
              Complétez le chargement de cette livraison en cours.
              {!isSuperAdmin && " Le Super Admin devra confirmer avant que le stock ne soit déduit."}
            </p>
          </div>
          <button className="btn btn-primary" onClick={() => navigate(`/livraisons/${livraison.id}/ajouter`)}>
            Ajouter des produits
          </button>
        </div>
      )}

      {canAdd && pending && (
        <div className="detail-section ajout-pending">
          <h2>Demande d'ajout de produits</h2>
          <p className="ajout-meta">
            Demandé par {pending.requested_by_name} le {formatDateTime(pending.requested_at)}
          </p>
          <ProductList items={pending.items} />
          {pending.reason && <p className="ajout-meta">Motif : {pending.reason}</p>}
          {!isEnCours && <p className="ajout-meta">La livraison n'est plus en cours : l'ajout ne peut pas être confirmé.</p>}
          {isSuperAdmin ? (
            <div className="ajout-actions">
              <button className="btn btn-secondary" onClick={() => openDialog('refuser')}>Refuser</button>
              {isEnCours && <button className="btn btn-primary" onClick={() => openDialog('confirmer')}>Confirmer l'ajout</button>}
            </div>
          ) : (
            <p className="ajout-meta">En attente de confirmation par le Super Admin.</p>
          )}
        </div>
      )}

      {history.length > 0 && (
        <div className="detail-section">
          <h2>Produits ajoutés en cours de livraison</h2>
          {history.map((a) => (
            <details key={a.id} className="ajout-history">
              <summary>
                <span>{formatDateTime(a.decided_at)}</span>
                <span className="ajout-history-units">{totals(a.items).units} unité(s)</span>
                <span className={STATUS[a.status].className}>{STATUS[a.status].label}</span>
              </summary>
              <ProductList items={a.items} />
              <p className="ajout-meta">
                Demandé par {a.requested_by_name}, {a.status === 'CONFIRME' ? 'confirmé' : 'refusé'} par {a.decided_by_name}
              </p>
              {a.reason && <p className="ajout-meta">Motif : {a.reason}</p>}
              {a.decision_note && <p className="ajout-meta">Réponse : {a.decision_note}</p>}
            </details>
          ))}
        </div>
      )}

      {dialog && pending && (
        <div className="modal-overlay" onClick={() => !submitting && setDialog(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480 }}>
            <h3 className="modal-title">{dialog === 'confirmer' ? "Confirmer l'ajout" : "Refuser l'ajout"}</h3>
            <div className="modal-summary">
              <p>Livraison <strong>{livraison.reference}</strong> de {livraison.commercial_name}</p>
              <ProductList items={pending.items} />
              {dialog === 'confirmer' && <p>Le stock du dépôt sera déduit et le commercial notifié.</p>}
            </div>
            {error && <div className="login-error">{error}</div>}
            <form onSubmit={handleSubmit}>
              <div className="form-group">
                {dialog === 'confirmer' ? (
                  <>
                    <label className="form-label" htmlFor="ajout-password">Votre mot de passe</label>
                    <input id="ajout-password" type="password" className="form-input" value={password} onChange={(e) => setPassword(e.target.value)} />
                  </>
                ) : (
                  <>
                    <label className="form-label" htmlFor="ajout-note">Motif du refus (optionnel)</label>
                    <textarea id="ajout-note" className="form-input" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
                  </>
                )}
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setDialog(null)} disabled={submitting}>Annuler</button>
                <button type="submit" className={`btn ${dialog === 'confirmer' ? 'btn-primary' : 'btn-danger'}`} disabled={submitting}>
                  {submitting ? '...' : dialog === 'confirmer' ? 'Confirmer' : 'Refuser'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
