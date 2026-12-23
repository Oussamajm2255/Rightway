import { useEffect, useRef, useState } from 'react';
import { MapContainer, TileLayer, Circle, CircleMarker } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import getPrecisePosition, {
  askForLocation, findLocationProblem, IMPRECISE_M, LOCATION_PROBLEMS,
} from '../lib/precisePosition';
import haptics from '../lib/haptics';

const RECHECK_MS = 2_000;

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

/**
 * The store's position. The phone is asked to turn its location on as soon as
 * the form opens; the position itself is taken when the commercial taps.
 */
function PositionField({ position, onChange }) {
  const [problem, setProblem] = useState(null); // key of LOCATION_PROBLEMS
  const [search, setSearch] = useState(null);   // null | 'running' | 'slow'
  const controller = useRef(null);

  const recheck = () => findLocationProblem().then(setProblem);

  useEffect(() => {
    recheck();
    askForLocation().then(recheck);
    return () => controller.current?.abort();
  }, []);

  // Turned on or allowed from the phone's settings: the warning goes away by itself
  const fixedInSettings = problem && problem !== 'noSignal' && !search;
  useEffect(() => {
    if (!fixedInSettings) return undefined;
    const timer = setInterval(recheck, RECHECK_MS);
    return () => clearInterval(timer);
  }, [fixedInSettings]);

  async function locate() {
    controller.current = new AbortController();
    setSearch('running');
    try {
      onChange(await getPrecisePosition({ signal: controller.current.signal, onSlow: () => setSearch('slow') }));
      setProblem(null);
      haptics.success();
    } catch (err) {
      setProblem(err.problem);
    } finally {
      setSearch(null);
    }
  }

  let action = position ? 'Reprendre la position' : 'Prendre la position du magasin';
  if (problem) action = LOCATION_PROBLEMS[problem].action;
  if (search) action = 'Recherche de la position…';

  return (
    <div className="form-group">
      <span className="form-label">Localisation</span>
      {position && <PositionMap position={position} />}
      {problem && !search && <p className="yellow-banner" role="alert">{LOCATION_PROBLEMS[problem].message}</p>}
      <button type="button" className={`btn ${problem ? 'btn-primary' : 'btn-secondary'} btn-lg btn-full`} onClick={locate} disabled={Boolean(search)}>
        {action}
      </button>
      {search === 'slow' && (
        <p className="field-status" role="status">La recherche continue. Sortez devant le magasin pour aider le GPS.</p>
      )}
      {position && !search && !problem && (
        position.accuracy > IMPRECISE_M
          ? <p className="field-status is-warning" role="status">Position peu précise (± {Math.round(position.accuracy)} m). Sortez devant le magasin et reprenez-la.</p>
          : <p className="field-status is-ok" role="status">Position enregistrée (± {Math.round(position.accuracy)} m)</p>
      )}
    </div>
  );
}

export default PositionField;
