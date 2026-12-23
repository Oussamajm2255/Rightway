import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { MapContainer, TileLayer, Circle, CircleMarker } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import { apiGet, apiPost } from '../lib/api';
import getPrecisePosition from '../lib/precisePosition';
import useTicketCode from '../lib/useTicketCode';
import { STORE_PHOTOS } from '../lib/photo';
import TicketCodeField from '../components/TicketCodeField';
import StorePhotosField from '../components/StorePhotosField';
import { useToast } from '../context/ToastContext';
import haptics from '../lib/haptics';
import './ClientsPage.css';

const IMPRECISE_M = 100;

async function checkTicket(code) {
  try {
    await apiGet(`/clients/tickets/${code}`);
    return { status: 'ok', message: 'Ticket valide' };
  } catch (err) {
    return err.status >= 400 && err.status < 500
      ? { status: 'refused', message: err.message }
      : { status: 'ok', message: 'Pas de connexion : le ticket sera vérifié à l\'enregistrement.' };
  }
}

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
  const location = useLocation();
  const toast = useToast();

  const { code, ticket, changeCode } = useTicketCode(checkTicket);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [position, setPosition] = useState(null);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState('');
  const [photos, setPhotos] = useState({}); // { outside, inside }
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Arriving from a visit scan of a ticket that is not used yet
  useEffect(() => {
    if (location.state?.code) changeCode(location.state.code);
  }, []);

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
    ...STORE_PHOTOS.map(({ kind, missing: label }) => !photos[kind] && label),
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
        photo_outside: photos.outside,
        photo_inside: photos.inside,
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
    <div className="clients-page client-form-page" data-no-pull-refresh>
      <div className="brand-masthead">
        <div>
          <h1 className="page-title">Nouveau client</h1>
          <p className="page-subtitle">Collez le ticket, puis remplissez la fiche</p>
        </div>
      </div>

      <form className="client-form" onSubmit={handleSubmit} noValidate>
        <TicketCodeField code={code} ticket={ticket} onChange={(value) => { setError(''); changeCode(value); }} />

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

        <StorePhotosField photos={photos} onChange={setPhotos} />

        {error && <div className="error-banner" role="alert">{error}</div>}

        <button type="submit" className="btn btn-primary btn-lg btn-full" disabled={missing.length > 0 || saving}>
          {saving ? 'Enregistrement…' : 'Enregistrer le client'}
        </button>
        {missing.length > 0 && <p className="client-form-missing">Il manque : {missing.join(', ')}</p>}
      </form>
    </div>
  );
}

export default NewClientPage;
