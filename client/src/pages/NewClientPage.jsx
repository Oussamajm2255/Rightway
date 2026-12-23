import { useState, useRef, lazy, Suspense } from 'react';
import { useNavigate } from 'react-router-dom';
import { MapContainer, TileLayer, Circle, CircleMarker } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import { apiGet, apiPost } from '../lib/api';
import getPrecisePosition from '../lib/precisePosition';
import { cleanTicketCode, isTicketCode, TICKET_LENGTH } from '../lib/ticketCode';
import { useToast } from '../context/ToastContext';
import haptics from '../lib/haptics';
import './ClientsPage.css';

const BarcodeScanner = lazy(() => import('../components/BarcodeScanner'));

const IMPRECISE_M = 100;

function PositionMap({ position }) {
  const center = [position.latitude, position.longitude];
  return (
    <MapContainer
      key={center.join()}
      center={center}
      zoom={position.accuracy > IMPRECISE_M ? 14 : 17}
      className="client-map"
      zoomControl={false}
      dragging={false}
      touchZoom={false}
      doubleClickZoom={false}
      scrollWheelZoom={false}
      keyboard={false}
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      <Circle center={center} radius={position.accuracy} pathOptions={{ color: '#047857', weight: 1, fillOpacity: 0.12 }} />
      <CircleMarker center={center} radius={8} pathOptions={{ color: '#fff', weight: 3, fillColor: '#047857', fillOpacity: 1 }} />
    </MapContainer>
  );
}

function NewClientPage() {
  const navigate = useNavigate();
  const toast = useToast();

  const [code, setCode] = useState('');
  const [ticket, setTicket] = useState({ status: 'empty' }); // empty | checking | ok | refused
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [position, setPosition] = useState(null);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState('');
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const latestCode = useRef('');

  async function changeCode(raw) {
    const value = cleanTicketCode(raw);
    if (value === latestCode.current) return;
    latestCode.current = value;
    setCode(value);
    setError('');
    if (value.length < TICKET_LENGTH) { setTicket({ status: 'empty' }); return; }
    if (!isTicketCode(value)) {
      setTicket({ status: 'refused', message: 'Le code doit commencer par EL suivi de 6 chiffres.' });
      return;
    }

    setTicket({ status: 'checking', message: 'Vérification du ticket…' });
    let next = { status: 'ok', message: 'Ticket valide' };
    try {
      await apiGet(`/clients/tickets/${value}`);
    } catch (err) {
      next = err.status >= 400 && err.status < 500
        ? { status: 'refused', message: err.message }
        : { status: 'ok', message: 'Pas de connexion : le ticket sera vérifié à l\'enregistrement.' };
    }
    if (latestCode.current === value) setTicket(next);
  }

  async function locate() {
    setLocating(true);
    setLocationError('');
    try {
      setPosition(await getPrecisePosition());
      haptics.success();
    } catch (err) {
      setLocationError(err.message);
    } finally {
      setLocating(false);
    }
  }

  const missing = [
    ticket.status !== 'ok' && 'le ticket',
    name.trim().length < 2 && 'le nom',
    address.trim().length < 3 && 'l\'adresse',
    !position && 'la localisation',
  ].filter(Boolean);

  async function handleSubmit(e) {
    e.preventDefault();
    if (missing.length || saving) return;
    setSaving(true);
    setError('');
    try {
      await apiPost('/clients', {
        name: name.trim(),
        address: address.trim(),
        barcode: code,
        latitude: position.latitude,
        longitude: position.longitude,
        location_accuracy: position.accuracy,
      });
      haptics.success();
      toast.success(`${name.trim()} est enregistré.`);
      navigate('/clients', { replace: true });
    } catch (err) {
      setError(err.status ? err.message : 'Pas de connexion. Rien n\'est perdu : réessayez dès que le réseau revient.');
      setSaving(false);
    }
  }

  return (
    <div className="clients-page client-form-page">
      <div className="brand-masthead">
        <div>
          <h1 className="page-title">Nouveau client</h1>
          <p className="page-subtitle">Collez le ticket, puis remplissez la fiche</p>
        </div>
      </div>

      <form className="client-form" onSubmit={handleSubmit} noValidate>
        <div className="form-group">
          <label className="form-label" htmlFor="client-code">Code-barres du ticket</label>
          <button type="button" className="btn btn-secondary btn-lg btn-full" onClick={() => setScanning(true)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3M8 8v8M12 8v8M16 8v8" />
            </svg>
            Scanner le ticket
          </button>
          <input
            id="client-code"
            className="form-input client-code-input"
            value={code}
            onChange={(e) => changeCode(e.target.value)}
            placeholder="ou tapez le code : EL010001"
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            aria-describedby="client-code-status"
          />
          <p id="client-code-status" className={`field-status is-${ticket.status}`} role="status">{ticket.message}</p>
        </div>

        <div className="form-group">
          <label className="form-label" htmlFor="client-name">Nom du magasin</label>
          <input id="client-name" className="form-input" value={name} maxLength={150} autoComplete="off"
            onChange={(e) => setName(e.target.value)} placeholder="Épicerie Ben Salah" />
        </div>

        <div className="form-group">
          <label className="form-label" htmlFor="client-address">Adresse</label>
          <input id="client-address" className="form-input" value={address} maxLength={255} autoComplete="off"
            onChange={(e) => setAddress(e.target.value)} placeholder="Rue, quartier, ville" />
        </div>

        <div className="form-group">
          <span className="form-label">Localisation</span>
          {position && <PositionMap position={position} />}
          <button type="button" className="btn btn-secondary btn-lg btn-full" onClick={locate} disabled={locating}>
            {locating ? 'Recherche de la position…' : position ? 'Reprendre la position' : 'Prendre la position du magasin'}
          </button>
          {locationError && <p className="field-status is-refused" role="alert">{locationError}</p>}
          {position && !locating && !locationError && (
            position.accuracy > IMPRECISE_M
              ? <p className="field-status is-warning" role="status">Position peu précise (± {Math.round(position.accuracy)} m). Sortez devant le magasin et reprenez-la.</p>
              : <p className="field-status is-ok" role="status">Position enregistrée (± {Math.round(position.accuracy)} m)</p>
          )}
        </div>

        {error && <div className="error-banner" role="alert">{error}</div>}

        <button type="submit" className="btn btn-primary btn-lg btn-full" disabled={missing.length > 0 || saving}>
          {saving ? 'Enregistrement…' : 'Enregistrer le client'}
        </button>
        {missing.length > 0 && <p className="client-form-missing">Il manque : {missing.join(', ')}</p>}
      </form>

      {scanning && (
        <Suspense fallback={null}>
          <BarcodeScanner
            onScan={(scanned) => { setScanning(false); changeCode(scanned); }}
            onClose={() => setScanning(false)}
          />
        </Suspense>
      )}
    </div>
  );
}

export default NewClientPage;
