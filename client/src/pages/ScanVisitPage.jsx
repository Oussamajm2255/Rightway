import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiGet, apiPost } from '../lib/api';
import getPrecisePosition from '../lib/precisePosition';
import useTicketCode from '../lib/useTicketCode';
import { formatDistance } from '../lib/geo';
import { formatTime } from '../lib/utils';
import haptics from '../lib/haptics';
import TicketCodeField from '../components/TicketCodeField';
import './ClientsPage.css';

const OFFLINE = 'Pas de connexion. Réessayez dès que le réseau revient.';
const isRefusal = (err) => err.status >= 400 && err.status < 500;

async function findStore(code) {
  try {
    const { client } = await apiGet(`/clients/tickets/${code}/store`);
    if (client) return { status: 'ok', client };
    return { status: 'refused', message: 'Ce ticket n\'est pas encore attribué à un magasin.', unregistered: true };
  } catch (err) {
    return { status: 'refused', message: err.status ? err.message : OFFLINE, canRetry: !isRefusal(err) };
  }
}

function VisitFlow({ onAgain }) {
  const { code, ticket, changeCode, recheck } = useTicketCode(findStore);
  const [visit, setVisit] = useState({ step: 'locating' }); // locating | saving | done | failed
  const search = useRef(null);

  useEffect(() => () => search.current?.abort(), []);

  async function recordVisit() {
    search.current = new AbortController();
    try {
      setVisit({ step: 'locating' });
      const position = await getPrecisePosition({
        signal: search.current.signal,
        onSlow: () => setVisit({ step: 'locating', slow: true }),
      });
      setVisit({ step: 'saving' });
      const result = await apiPost('/clients/visits', {
        barcode: code,
        latitude: position.latitude,
        longitude: position.longitude,
        location_accuracy: position.accuracy,
      }).catch((err) => { throw err.status ? err : new Error(OFFLINE); });
      haptics.success();
      setVisit({ step: 'done', ...result });
    } catch (err) {
      setVisit({ step: 'failed', message: err.message, action: err.action });
    }
  }

  // The store is known: the rest needs nothing from the commercial
  useEffect(() => {
    if (ticket.client) recordVisit();
  }, [ticket.client]);

  if (!ticket.client) {
    return (
      <div className="client-form">
        <TicketCodeField code={code} ticket={ticket} onChange={changeCode} autoScan />
        {ticket.canRetry && (
          <button type="button" className="btn btn-primary btn-lg btn-full" onClick={recheck}>Réessayer</button>
        )}
        {ticket.unregistered && (
          <Link to="/clients/nouveau" state={{ code }} className="btn btn-primary btn-lg btn-full">
            Enregistrer ce magasin
          </Link>
        )}
      </div>
    );
  }

  const { step } = visit;
  return (
    <>
      <div className="visit-card">
        <p className="visit-store">{ticket.client.name}</p>
        <p className="visit-address">{ticket.client.address}</p>
        <div role="status">
          {step === 'locating' && (
            <p className="visit-state">
              Recherche de votre position…{visit.slow && ' Rapprochez-vous de l\'entrée pour aider le GPS.'}
            </p>
          )}
          {step === 'saving' && <p className="visit-state">Enregistrement de la visite…</p>}
          {step === 'done' && (
            <p className="visit-state is-done">
              {visit.repeated
                ? `Visite déjà enregistrée à ${formatTime(visit.visit.visited_at)}`
                : `Visite enregistrée à ${formatTime(visit.visit.visited_at)}`}
            </p>
          )}
          {step === 'failed' && <p className="visit-state is-failed">Visite non enregistrée. {visit.message}</p>}
        </div>
        {step === 'done' && visit.visit.presence === 'FAR' && (
          <p className="yellow-banner">
            Position relevée à {formatDistance(visit.visit.distance_m)} du magasin.
          </p>
        )}
      </div>
      {step === 'failed' && (
        <button type="button" className="btn btn-primary btn-lg btn-full" onClick={recordVisit}>{visit.action || 'Réessayer'}</button>
      )}
      {step === 'done' && (
        <button type="button" className="btn btn-primary btn-lg btn-full" onClick={onAgain}>Scanner un autre magasin</button>
      )}
    </>
  );
}

function ScanVisitPage() {
  const [round, setRound] = useState(0);
  return (
    <div className="clients-page client-form-page">
      <div className="brand-masthead">
        <div>
          <h1 className="page-title">Nouvelle visite</h1>
          <p className="page-subtitle">Scannez le ticket collé dans le magasin</p>
        </div>
      </div>
      <VisitFlow key={round} onAgain={() => setRound(round + 1)} />
      <Link to="/clients" className="btn btn-ghost btn-lg btn-full visit-back">Retour à mes clients</Link>
    </div>
  );
}

export default ScanVisitPage;
