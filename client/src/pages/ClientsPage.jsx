import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiGet, apiPost } from '../lib/api';
import { formatDate, formatDateTime } from '../lib/utils';
import { useToast } from '../context/ToastContext';
import { mapUrl } from '../lib/geo';
import ClientPhotosModal from '../components/ClientPhotosModal';
import ClientsTabs from '../components/ClientsTabs';
import CommercialFilter from '../components/CommercialFilter';
import Pager from '../components/Pager';
import './ClientsPage.css';

function DeleteClientModal({ client, onClose, onDeleted }) {
  const [password, setPassword] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    if (deleting) return;
    setDeleting(true);
    setError('');
    try {
      await apiPost(`/clients/${client.id}/delete`, { password });
      onDeleted(client);
    } catch (err) {
      setError(err.status ? err.message : 'Pas de connexion. Réessayez dès que le réseau revient.');
      setDeleting(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={() => !deleting && onClose()}>
      <div className="modal-card" role="dialog" aria-modal="true" aria-labelledby="delete-client-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="delete-client-title" className="modal-title">Supprimer le client</h2>
        <div className="modal-summary">
          <p className="summary-highlight">{client.name}</p>
          <p>{client.address}</p>
          <p>Ticket {client.barcode}, commercial {client.commercial_name}</p>
        </div>
        <p className="modal-warning">
          Le magasin, ses photos et l'historique de ses visites seront supprimés définitivement. Son ticket redeviendra disponible pour {client.commercial_name}.
        </p>
        {error && <div className="login-error" role="alert">{error}</div>}
        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label className="form-label" htmlFor="delete-client-password">Votre mot de passe</label>
            <input id="delete-client-password" type="password" className="form-input" autoComplete="current-password"
              value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <div className="modal-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={deleting}>Annuler</button>
            <button type="submit" className="btn btn-danger" disabled={!password || deleting}>
              {deleting ? 'Suppression…' : 'Supprimer'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function ClientsPage() {
  const { user } = useAuth();
  const toast = useToast();
  const isAdmin = user.role === 'SUPER_ADMIN';

  const [data, setData] = useState(null); // { clients, total, page, page_size }
  const [search, setSearch] = useState('');
  const [commercialId, setCommercialId] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [deletingClient, setDeletingClient] = useState(null);
  const [photosOf, setPhotosOf] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ page });
        if (search.trim()) params.set('search', search.trim());
        if (commercialId) params.set('commercial_id', commercialId);
        const result = await apiGet(`/clients?${params}`);
        if (stale) return;
        setData(result);
        setError('');
      } catch (err) {
        if (!stale) setError(err.message);
      }
    }, search ? 250 : 0);
    return () => { stale = true; clearTimeout(timer); };
  }, [search, commercialId, page, reloadKey]);

  function handleDeleted(client) {
    setDeletingClient(null);
    toast.success(`${client.name} est supprimé. Le ticket ${client.barcode} est de nouveau disponible.`);
    // The last store of a page leaves it empty: go back one page
    if (data.clients.length === 1 && page > 1) setPage(page - 1);
    else setReloadKey((key) => key + 1);
  }

  const filtered = Boolean(search.trim() || commercialId);

  return (
    <div className="clients-page">
      <div className="brand-masthead">
        <div>
          <h1 className="page-title">{isAdmin ? 'Clients' : 'Mes clients'}</h1>
          <p className="page-subtitle">
            {data ? `${data.total} magasin${data.total > 1 ? 's' : ''}` : 'Magasins enregistrés'}
          </p>
        </div>
        {!isAdmin && (
          <div className="clients-actions">
            <Link to="/clients/scanner" className="btn btn-primary">Scanner une visite</Link>
            <Link to="/clients/nouveau" className="btn btn-outline">Nouveau client</Link>
          </div>
        )}
      </div>

      <ClientsTabs />

      <div className="filters-bar">
        <input
          type="search"
          className="form-input"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          placeholder="Nom, adresse ou code-barres"
          aria-label="Rechercher un client"
        />
        {isAdmin && (
          <CommercialFilter value={commercialId} onChange={(id) => { setCommercialId(id); setPage(1); }} />
        )}
      </div>

      {error && <div className="error-banner">{error}</div>}

      {!data ? (!error && <div className="loading-state">Chargement...</div>) : data.clients.length === 0 ? (
        <div className="empty-state">
          <p className="empty-state-title">{filtered ? 'Aucun client trouvé' : 'Aucun client pour le moment'}</p>
          {!filtered && (
            <p className="empty-state-subtitle">
              {isAdmin
                ? 'Les magasins enregistrés par les commerciaux apparaîtront ici.'
                : 'À votre première vente dans un magasin, collez un ticket et enregistrez-le ici.'}
            </p>
          )}
        </div>
      ) : (
        <div className="table-container cards-on-mobile">
          <table className="data-table">
            <thead>
              <tr>
                <th>Magasin</th><th>Adresse</th><th>Code-barres</th>
                {isAdmin && <th>Commercial</th>}
                <th>Photos</th><th>Position</th><th>Enregistré le</th><th>Dernière visite</th>
                {isAdmin && <th aria-label="Actions" />}
              </tr>
            </thead>
            <tbody>
              {data.clients.map((c) => (
                <tr key={c.id}>
                  <td data-label="Magasin"><strong>{c.name}</strong></td>
                  <td data-label="Adresse">{c.address}</td>
                  <td className="td-code" data-label="Code-barres">{c.barcode}</td>
                  {isAdmin && <td data-label="Commercial">{c.commercial_name}</td>}
                  <td data-label="Photos">
                    {c.has_photos
                      ? <button type="button" className="client-photos-link" onClick={() => setPhotosOf(c)}>Voir les photos</button>
                      : 'Aucune'}
                  </td>
                  <td data-label="Position">
                    <a className="client-map-link" href={mapUrl(c)} target="_blank" rel="noopener noreferrer">
                      Voir sur la carte{c.location_accuracy > 100 ? ` (± ${c.location_accuracy} m)` : ''}
                    </a>
                  </td>
                  <td className="td-date" data-label="Enregistré le">{formatDate(c.created_at)}</td>
                  <td className="td-date" data-label="Dernière visite">
                    <span>{formatDateTime(c.last_visit_at)}<br />{c.visit_count} visite{c.visit_count > 1 ? 's' : ''}</span>
                  </td>
                  {isAdmin && (
                    <td className="td-actions">
                      <button type="button" className="btn btn-sm btn-outline-danger" title="Supprimer"
                        aria-label={`Supprimer ${c.name}`} onClick={() => setDeletingClient(c)}>
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                        </svg>
                        <span className="client-delete-label">Supprimer</span>
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && <Pager page={page} total={data.total} pageSize={data.page_size} onChange={setPage} />}

      {photosOf && <ClientPhotosModal client={photosOf} onClose={() => setPhotosOf(null)} />}

      {deletingClient && (
        <DeleteClientModal client={deletingClient} onClose={() => setDeletingClient(null)} onDeleted={handleDeleted} />
      )}
    </div>
  );
}

export default ClientsPage;
