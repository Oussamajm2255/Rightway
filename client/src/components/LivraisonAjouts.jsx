import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiPut } from '../lib/api';
import './LivraisonAjouts.css';

const HISTORY_STATUS = {
  CONFIRME: { label: 'Reçu', className: 'badge badge-ok' },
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

/** Who has agreed so far, and who everyone is waiting for. */
function Steps({ ajout, commercialName }) {
  const approved = ajout.status === 'A_RECEVOIR';
  const steps = [
    { label: 'Demande', who: ajout.requested_by_name, date: ajout.requested_at, state: 'done' },
    { label: 'Super Admin', who: ajout.approved_by_name, date: ajout.approved_at, state: approved ? 'done' : 'current' },
    { label: 'Commercial', who: commercialName, state: approved ? 'current' : 'todo' },
  ];
  return (
    <ol className="ajout-steps">
      {steps.map((s, index) => (
        <li key={s.label} className={`ajout-step ajout-step-${s.state}`} aria-current={s.state === 'current' ? 'step' : undefined}>
          <span className="ajout-step-dot" aria-hidden="true">{s.state === 'done' ? '✓' : index + 1}</span>
          <span className="ajout-step-label">{s.label}</span>
          {s.who && <span className="ajout-step-meta">{s.who}</span>}
          <span className="ajout-step-meta">
            {s.date ? formatDateTime(s.date) : s.state === 'current' ? 'En attente' : 'À venir'}
          </span>
        </li>
      ))}
    </ol>
  );
}

function historyText(a) {
  const steps = [`Demandé par ${a.requested_by_name}`];
  if (a.approved_by_name && a.approved_by !== a.requested_by) steps.push(`approuvé par ${a.approved_by_name}`);
  // Additions made before the commercial had to confirm have no approver
  const received = a.approved_by_name ? 'reçu' : 'confirmé';
  steps.push(`${a.status === 'CONFIRME' ? received : 'refusé'} par ${a.decided_by_name}`);
  return steps.join(', ');
}

const DIALOGS = {
  confirmer: { title: "Approuver l'ajout", submit: 'Approuver', hint: 'Le commercial devra ensuite confirmer la réception. Le stock sera déduit à ce moment-là.', needsPassword: true },
  refuser: { title: "Refuser l'ajout", submit: 'Refuser', noteLabel: 'Motif du refus (optionnel)' },
  annuler: { title: "Annuler l'ajout", submit: "Annuler l'ajout", hint: "Le commercial n'a pas encore confirmé : le stock n'a pas bougé.", noteLabel: 'Motif (optionnel)', endpoint: 'refuser' },
  recevoir: { title: 'Confirmer la réception', submit: 'Confirmer', hint: 'Ces produits seront ajoutés à votre chargement et vous en serez responsable.', needsPassword: true },
  decliner: { title: 'Refuser les produits', submit: 'Refuser', hint: 'Votre chargement ne changera pas. Le Super Admin sera prévenu.', noteLabel: 'Que se passe-t-il ?', noteRequired: true, placeholder: 'Ex : il manque 2 cartons' },
};

/**
 * Products added to a livraison on the road: the request button, the addition
 * under way (Super Admin approves, then the commercial confirms), and the past ones.
 */
export default function LivraisonAjouts({ livraison, role, onUpdate }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(null); // { name: a DIALOGS key, ajout }
  const [password, setPassword] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const isSuperAdmin = role === 'SUPER_ADMIN';
  const isCommercial = role === 'COMMERCIAL';
  const canAdd = isSuperAdmin || role === 'MAGASINIER';
  const isEnCours = livraison.status === 'EN_COURS';
  const ajouts = livraison.ajouts || [];
  const current = ajouts.find((a) => a.status === 'EN_ATTENTE' || a.status === 'A_RECEVOIR');
  const toReceive = current?.status === 'A_RECEVOIR';
  // Commercials only see the additions that reached them
  const history = ajouts.filter((a) => a.status === 'CONFIRME' || (a.status === 'REFUSE' && (!isCommercial || a.approved_at)));
  const dialog = open && DIALOGS[open.name];

  function openDialog(name) {
    setOpen({ name, ajout: current });
    setPassword('');
    setNote('');
    setError('');
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (dialog.needsPassword && !password) { setError('Mot de passe requis.'); return; }
    if (dialog.noteRequired && !note.trim()) { setError('Indiquez le motif du refus.'); return; }
    setError('');
    setSubmitting(true);
    try {
      const body = dialog.needsPassword ? { password } : { note };
      const data = await apiPut(`/livraisons/${livraison.id}/ajouts/${open.ajout.id}/${dialog.endpoint || open.name}`, body);
      setOpen(null);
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
      {canAdd && isEnCours && !current && (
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
              {isSuperAdmin
                ? ' Le commercial devra confirmer la réception avant que le stock ne soit déduit.'
                : ' Le Super Admin approuve, puis le commercial confirme la réception.'}
            </p>
          </div>
          <button className="btn btn-primary" onClick={() => navigate(`/livraisons/${livraison.id}/ajouter`)}>
            Ajouter des produits
          </button>
        </div>
      )}

      {isCommercial && toReceive && (
        <section className="ajout-pending ajout-receive" aria-labelledby="ajout-receive-title">
          <h2 id="ajout-receive-title">Produits à recevoir</h2>
          <p className="ajout-meta">Comptez les produits avant de confirmer. Ils rejoindront ensuite votre chargement.</p>
          <ProductList items={current.items} />
          {current.reason && <p className="ajout-meta">Motif : {current.reason}</p>}
          {isEnCours ? (
            <div className="ajout-actions">
              <button className="btn btn-secondary" onClick={() => openDialog('decliner')}>Refuser</button>
              <button className="btn btn-primary" onClick={() => openDialog('recevoir')}>J'ai tout reçu</button>
            </div>
          ) : (
            <p className="ajout-meta">Vous pourrez confirmer quand la livraison sera de nouveau en cours.</p>
          )}
        </section>
      )}

      {!isCommercial && current && (
        <section className="ajout-pending" aria-labelledby="ajout-pending-title">
          <h2 id="ajout-pending-title">Ajout de produits en attente</h2>
          <Steps ajout={current} commercialName={livraison.commercial_name} />
          <ProductList items={current.items} />
          {current.reason && <p className="ajout-meta">Motif : {current.reason}</p>}
          {!isEnCours && <p className="ajout-meta">La livraison n'est plus en cours : l'ajout ne peut pas avancer.</p>}
          {isSuperAdmin && (
            <div className="ajout-actions">
              {toReceive
                ? <button className="btn btn-secondary" onClick={() => openDialog('annuler')}>Annuler l'ajout</button>
                : <button className="btn btn-secondary" onClick={() => openDialog('refuser')}>Refuser</button>}
              {!toReceive && isEnCours && <button className="btn btn-primary" onClick={() => openDialog('confirmer')}>Approuver l'ajout</button>}
            </div>
          )}
        </section>
      )}

      {history.length > 0 && (
        <div className="detail-section">
          <h2>Produits ajoutés en cours de livraison</h2>
          {history.map((a) => (
            <details key={a.id} className="ajout-history">
              <summary>
                <span>{formatDateTime(a.decided_at)}</span>
                <span className="ajout-history-units">{totals(a.items).units} unité(s)</span>
                <span className={HISTORY_STATUS[a.status].className}>{HISTORY_STATUS[a.status].label}</span>
              </summary>
              <ProductList items={a.items} />
              <p className="ajout-meta">{historyText(a)}</p>
              {a.reason && <p className="ajout-meta">Motif : {a.reason}</p>}
              {a.decision_note && <p className="ajout-meta">Réponse : {a.decision_note}</p>}
            </details>
          ))}
        </div>
      )}

      {dialog && (
        <div className="modal-overlay" onClick={() => !submitting && setOpen(null)}>
          <div className="modal-card" role="dialog" aria-modal="true" aria-labelledby="ajout-dialog-title" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480 }}>
            <h3 className="modal-title" id="ajout-dialog-title">{dialog.title}</h3>
            <div className="modal-summary">
              <p>Livraison <strong>{livraison.reference}</strong>{!isCommercial && ` de ${livraison.commercial_name}`}</p>
              <ProductList items={open.ajout.items} />
              {dialog.hint && <p>{dialog.hint}</p>}
            </div>
            {error && <div className="login-error" role="alert">{error}</div>}
            <form onSubmit={handleSubmit}>
              <div className="form-group">
                {dialog.needsPassword ? (
                  <>
                    <label className="form-label" htmlFor="ajout-password">Votre mot de passe</label>
                    <input id="ajout-password" type="password" autoComplete="current-password" className="form-input" value={password} onChange={(e) => setPassword(e.target.value)} />
                  </>
                ) : (
                  <>
                    <label className="form-label" htmlFor="ajout-note">{dialog.noteLabel}</label>
                    <textarea id="ajout-note" className="form-input" rows={2} maxLength={300} placeholder={dialog.placeholder} value={note} onChange={(e) => setNote(e.target.value)} />
                  </>
                )}
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setOpen(null)} disabled={submitting}>Retour</button>
                <button type="submit" className={`btn ${dialog.needsPassword ? 'btn-primary' : 'btn-danger'}`} disabled={submitting}>
                  {submitting ? '...' : dialog.submit}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
