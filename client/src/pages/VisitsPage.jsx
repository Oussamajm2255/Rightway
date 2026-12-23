import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { apiGet } from '../lib/api';
import { toYMD } from '../lib/datePresets';
import { formatDistance, mapUrl } from '../lib/geo';
import { formatTime } from '../lib/utils';
import ClientsTabs from '../components/ClientsTabs';
import CommercialFilter from '../components/CommercialFilter';
import Pager from '../components/Pager';
import './ClientsPage.css';

const REFRESH_MS = 30_000;

function Presence({ visit }) {
  if (visit.presence === 'FAR') return <span className="badge badge-status-warning">À {formatDistance(visit.distance_m)} du magasin</span>;
  if (visit.presence === 'UNSURE') return <span className="badge badge-status-closed">Position imprécise</span>;
  return <span className="badge badge-ok">Sur place</span>;
}

function VisitsPage() {
  const { user } = useAuth();
  const isAdmin = user.role === 'SUPER_ADMIN';

  const [date, setDate] = useState(() => toYMD(new Date()));
  const [commercialId, setCommercialId] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null); // { visits, total, page_size, fetchedAt }
  const [error, setError] = useState('');
  const isToday = date === toYMD(new Date());

  useEffect(() => {
    if (!date) return undefined;
    let stale = false;
    async function load() {
      try {
        const params = new URLSearchParams({ date, page });
        if (commercialId) params.set('commercial_id', commercialId);
        const result = await apiGet(`/clients/visits?${params}`);
        if (stale) return;
        setData({ ...result, fetchedAt: new Date() });
        setError('');
      } catch (err) {
        if (!stale) setError(err.status ? err.message : 'Pas de connexion. La liste n\'est plus à jour.');
      }
    }
    load();
    // Today's list is live; coming back to the app refreshes it at once
    const refresh = () => { if (isToday && !document.hidden) load(); };
    const timer = setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      stale = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [date, commercialId, page, isToday]);

  return (
    <div className="clients-page">
      <div className="brand-masthead">
        <div>
          <h1 className="page-title">{isAdmin ? 'Visites' : 'Mes visites'}</h1>
          <p className="page-subtitle">
            {data ? `${data.total} visite${data.total > 1 ? 's' : ''}` : 'Passages dans les magasins'}
            {data && isToday && ` · actualisé à ${formatTime(data.fetchedAt)}`}
          </p>
        </div>
      </div>

      <ClientsTabs />

      <div className="filters-bar">
        <input type="date" className="form-input" value={date} max={toYMD(new Date())} aria-label="Jour" required
          onChange={(e) => { if (e.target.value) { setDate(e.target.value); setPage(1); } }} />
        {isAdmin && <CommercialFilter value={commercialId} onChange={(id) => { setCommercialId(id); setPage(1); }} />}
      </div>

      {error && <div className="error-banner">{error}</div>}

      {!data ? (!error && <div className="loading-state">Chargement...</div>) : data.visits.length === 0 ? (
        <div className="empty-state">
          <p className="empty-state-title">Aucune visite {isToday ? 'aujourd\'hui' : 'ce jour-là'}</p>
        </div>
      ) : (
        <div className="table-container cards-on-mobile">
          <table className="data-table">
            <thead>
              <tr>
                <th>Heure</th><th>Magasin</th><th>Adresse</th>
                {isAdmin && <th>Commercial</th>}
                <th>Présence</th><th>Position</th>
              </tr>
            </thead>
            <tbody>
              {data.visits.map((v) => (
                <tr key={v.id}>
                  <td className="td-date" data-label="Heure">{formatTime(v.visited_at)}</td>
                  <td data-label="Magasin">
                    <span><strong>{v.client_name}</strong>{v.is_first && <span className="badge badge-ok visit-new">Nouveau</span>}</span>
                  </td>
                  <td data-label="Adresse">{v.client_address}</td>
                  {isAdmin && <td data-label="Commercial">{v.commercial_name}</td>}
                  <td data-label="Présence"><Presence visit={v} /></td>
                  <td data-label="Position">
                    <a className="client-map-link" href={mapUrl(v)} target="_blank" rel="noopener noreferrer">Voir sur la carte</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && <Pager page={page} total={data.total} pageSize={data.page_size} onChange={setPage} />}
    </div>
  );
}

export default VisitsPage;
