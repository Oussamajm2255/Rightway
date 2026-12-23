import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiGet } from '../lib/api';
import { formatDateTime } from '../lib/utils';
import './ClientsPage.css';

const mapUrl = (c) => `https://www.google.com/maps/search/?api=1&query=${Number(c.latitude)},${Number(c.longitude)}`;

function ClientsPage() {
  const { user } = useAuth();
  const isAdmin = user.role === 'SUPER_ADMIN';

  const [data, setData] = useState(null); // { clients, total, page, page_size }
  const [commercials, setCommercials] = useState([]);
  const [search, setSearch] = useState('');
  const [commercialId, setCommercialId] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isAdmin) return;
    apiGet('/users?role=COMMERCIAL').then((d) => setCommercials(d.users)).catch(() => {});
  }, [isAdmin]);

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
  }, [search, commercialId, page]);

  const filtered = Boolean(search.trim() || commercialId);
  const totalPages = data ? Math.ceil(data.total / data.page_size) : 0;

  return (
    <div className="clients-page">
      <div className="brand-masthead">
        <div>
          <h1 className="page-title">{isAdmin ? 'Clients' : 'Mes clients'}</h1>
          <p className="page-subtitle">
            {data ? `${data.total} magasin${data.total > 1 ? 's' : ''}` : 'Magasins enregistrés'}
          </p>
        </div>
        {!isAdmin && <Link to="/clients/nouveau" className="btn btn-primary">Nouveau client</Link>}
      </div>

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
          <select className="form-input" value={commercialId} aria-label="Commercial"
            onChange={(e) => { setCommercialId(e.target.value); setPage(1); }}>
            <option value="">Tous les commerciaux</option>
            {commercials.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}
          </select>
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
                <th>Position</th><th>Enregistré le</th>
              </tr>
            </thead>
            <tbody>
              {data.clients.map((c) => (
                <tr key={c.id}>
                  <td data-label="Magasin"><strong>{c.name}</strong></td>
                  <td data-label="Adresse">{c.address}</td>
                  <td className="td-code" data-label="Code-barres">{c.barcode}</td>
                  {isAdmin && <td data-label="Commercial">{c.commercial_name}</td>}
                  <td data-label="Position">
                    <a className="client-map-link" href={mapUrl(c)} target="_blank" rel="noopener noreferrer">
                      Voir sur la carte{c.location_accuracy > 100 ? ` (± ${c.location_accuracy} m)` : ''}
                    </a>
                  </td>
                  <td className="td-date" data-label="Enregistré le">{formatDateTime(c.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <div className="clients-pager">
          <button type="button" className="btn btn-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Précédent</button>
          <span>Page {page} sur {totalPages}</span>
          <button type="button" className="btn btn-secondary" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>Suivant</button>
        </div>
      )}
    </div>
  );
}

export default ClientsPage;
