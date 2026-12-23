import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { apiGet, apiPost } from '../lib/api';
import useTicketCode from '../lib/useTicketCode';
import { STORE_PHOTOS } from '../lib/photo';
import TicketCodeField from '../components/TicketCodeField';
import PositionField from '../components/PositionField';
import StorePhotosField from '../components/StorePhotosField';
import { useToast } from '../context/ToastContext';
import haptics from '../lib/haptics';
import './ClientsPage.css';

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

function NewClientPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();

  const { code, ticket, changeCode } = useTicketCode(checkTicket);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [position, setPosition] = useState(null);
  const [photos, setPhotos] = useState({}); // { outside, inside }
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Arriving from a visit scan of a ticket that is not used yet
  useEffect(() => {
    if (location.state?.code) changeCode(location.state.code);
  }, []);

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

        <PositionField position={position} onChange={setPosition} />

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
