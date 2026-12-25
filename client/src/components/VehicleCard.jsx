import { useEffect, useState } from 'react';
import { apiGet, apiPut } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { mapUrl } from '../lib/geo';
import VehiclePlace from './VehiclePlace';
import { STATES, formatDuration, formatKm, formatMoment, vehicleName } from '../lib/vehicles';

function statusText(vehicle, state, now) {
  if (!vehicle.recorded_at) return 'Aucune position reçue';
  if (state === 'MOVING') return `En route à ${vehicle.speed} km/h`;
  if (state === 'SILENT') return `Sans nouvelles · ${formatDuration(now - new Date(vehicle.contact_at))}`;
  return `${STATES[state].label} depuis ${formatDuration(now - new Date(vehicle.still_since))}`;
}

function DriverSelect({ vehicle, onSaved }) {
  const { addToast } = useToast();
  const [people, setPeople] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiGet('/users').then((d) => setPeople(d.users.filter((u) => u.is_active))).catch(() => {});
  }, []);

  async function save(driver_id) {
    setSaving(true);
    try {
      const { vehicles } = await apiPut(`/vehicles/${vehicle.id}/driver`, { driver_id: driver_id || null });
      onSaved(vehicles);
      addToast('Conducteur enregistré.', 'success');
    } catch (err) {
      addToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  }

  // The current driver stays in the list even when their account is hidden
  const missing = vehicle.driver_id && !people?.some((p) => p.id === vehicle.driver_id);
  return (
    <label className="vehicle-driver">
      Conducteur
      <select className="form-input" value={vehicle.driver_id || ''} disabled={!people || saving} onChange={(e) => save(e.target.value)}>
        <option value="">Aucun</option>
        {missing && <option value={vehicle.driver_id}>{vehicle.driver_name}</option>}
        {people?.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
      </select>
    </label>
  );
}

function VehicleCard({ vehicle, state, now, today, selected, onSelect, onHistory, onDriverSaved }) {
  const { model, plate } = vehicleName(vehicle);
  return (
    <li className={`vehicle-card ${STATES[state].className}${selected ? ' selected' : ''}`}>
      <button type="button" className="vehicle-card-main" aria-expanded={selected} onClick={onSelect}>
        <span className="vehicle-card-head">
          {model}
          <span className={vehicle.driver_name ? 'vehicle-card-driver' : 'vehicle-card-driver none'}>{vehicle.driver_name || 'Sans conducteur'}</span>
        </span>
        <span className="vehicle-card-line">
          <span className="vehicle-card-status">{statusText(vehicle, state, now)}</span>
          {plate && <span className="vehicle-plate">{plate}</span>}
        </span>
        {vehicle.recorded_at && <VehiclePlace vehicle={vehicle} state={state} />}
        {today && (
          <span className="vehicle-card-meta">
            {formatKm(today.distance_m)} · {today.stops} arrêt{today.stops > 1 ? 's' : ''} aujourd'hui
          </span>
        )}
      </button>
      {selected && (
        <div className="vehicle-card-more">
          {vehicle.recorded_at && (
            <dl className="vehicle-facts">
              <div><dt>Moteur</dt><dd>{vehicle.ignition === null ? 'Inconnu' : vehicle.ignition ? 'Allumé' : 'Éteint'}</dd></div>
              <div><dt>Vitesse max</dt><dd>{today ? `${today.max_speed} km/h` : '—'}</dd></div>
              <div><dt>Conduite</dt><dd>{today ? formatDuration(today.driving_min * 60_000) : '—'}</dd></div>
              <div><dt>Compteur GPS</dt><dd>{vehicle.odometer_km ? `${vehicle.odometer_km.toLocaleString('fr-FR')} km` : '—'}</dd></div>
              <div><dt>Dernier contact</dt><dd>{formatMoment(vehicle.contact_at, now)}</dd></div>
            </dl>
          )}
          <DriverSelect vehicle={vehicle} onSaved={onDriverSaved} />
          <div className="vehicle-card-actions">
            {vehicle.driver_phone && <a className="btn btn-primary btn-sm" href={`tel:${vehicle.driver_phone.replace(/\s/g, '')}`}>Appeler</a>}
            <button type="button" className="btn btn-secondary btn-sm" onClick={onHistory}>Trajet du jour</button>
            {vehicle.recorded_at && (
              <a className="btn btn-secondary btn-sm" href={mapUrl(vehicle)} target="_blank" rel="noopener noreferrer">Google Maps</a>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

export default VehicleCard;
