import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import MapSheet from '../components/MapSheet';
import VehicleCard from '../components/VehicleCard';
import VehicleChips from '../components/VehicleChips';
import VehicleEvents, { FocusedEvent } from '../components/VehicleEvents';
import VehiclesMap from '../components/VehiclesMap';
import RoutePlayback from '../components/RoutePlayback';
import useLiveData from '../lib/useLiveData';
import useLiveVehicles from '../lib/useLiveVehicles';
import { toYMD } from '../lib/datePresets';
import { formatDate } from '../lib/utils';
import { STATES, formatDuration, formatKm, formatMoment, isCopying, pointAt, vehicleName, vehicleState } from '../lib/vehicles';
import './VehiclesPage.css';

const DAY_MS = 30_000;
const NONE = [];

const TABS = [
  { key: 'live', label: 'Véhicules' },
  { key: 'events', label: 'Événements' },
  { key: 'history', label: 'Trajets' },
];

const EVENT_FILTERS = [
  { key: '', label: 'Tous les événements' },
  { key: 'STOP', label: 'Arrêts' },
  { key: 'UNSCANNED', label: 'Tickets non scannés' },
  { key: 'SPEEDING', label: 'Vitesse élevée' },
  { key: 'SILENT', label: 'Sans nouvelles' },
];

const matches = (event, filter) => !filter || event.type === filter || (filter === 'UNSCANNED' && event.unscanned_store);

function countStates(shown) {
  return Object.entries(STATES)
    .map(([key, { label }]) => ({ label, count: shown.filter((s) => s.state === key).length }))
    .filter(({ count }) => count > 0)
    .map(({ label, count }) => `${count} ${label.toLowerCase()}`)
    .join(' · ');
}

function TrackingNotice({ tracking, vehicles, now }) {
  if (!tracking.configured) return <div className="vehicles-notice">Le suivi GPS n'est pas encore relié à la plateforme.</div>;
  if (tracking.refused) return <div className="error-banner">La plateforme GPS refuse le compte utilisé par Right Way. Les positions ne sont plus actualisées.</div>;
  const behind = vehicles.filter(isCopying).map((v) => v.route_until).sort();
  if (!tracking.failing && behind.length === 0) return null;
  if (!tracking.failing) {
    return (
      <div className="vehicles-notice">
        Copie de l'historique en cours : arrivée au {formatDate(behind[0])}. Les jours suivants s'ajoutent tout seuls.
      </div>
    );
  }
  return (
    <div className="vehicles-notice">
      La plateforme GPS ne répond pas.
      {tracking.synced_at && ` Positions de ${formatMoment(tracking.synced_at, now)}.`}
    </div>
  );
}

function DayField({ date, onChange }) {
  const today = toYMD(new Date());
  const move = (days) => {
    const [y, m, d] = date.split('-').map(Number);
    onChange(toYMD(new Date(y, m - 1, d + days)));
  };
  return (
    <div className="day-field">
      <button type="button" className="btn btn-secondary btn-sm" aria-label="Jour précédent" onClick={() => move(-1)}>‹</button>
      <input type="date" className="form-input" aria-label="Jour" required value={date} max={today}
        onChange={(e) => { if (e.target.value) onChange(e.target.value); }} />
      <button type="button" className="btn btn-secondary btn-sm" aria-label="Jour suivant" disabled={date >= today} onClick={() => move(1)}>›</button>
    </div>
  );
}

function VehicleSelect({ vehicles, value, onChange, all }) {
  return (
    <select className="form-input vehicle-select" aria-label="Véhicule" value={value ?? ''} onChange={(e) => onChange(Number(e.target.value) || null)}>
      {all && <option value="">Tous les véhicules</option>}
      {vehicles.map((v) => <option key={v.id} value={v.id}>{vehicleName(v).model} {vehicleName(v).plate}</option>)}
    </select>
  );
}

function VehiclesPage() {
  const [tab, setTab] = useState('live');
  const [selectedId, setSelectedId] = useState(null);
  const [following, setFollowing] = useState(false);
  const [date, setDate] = useState(() => toYMD(new Date()));
  const [filter, setFilter] = useState('');
  const [focus, setFocus] = useState(null);
  const [cursor, setCursor] = useState(0);
  const [camera, setCamera] = useState(null); // { points }: a new object moves the map
  const [covered, setCovered] = useState(0); // pixels of the map under the sheet
  const sheet = useRef(null);

  const today = toYMD(new Date());
  const live = useLiveVehicles();
  const stores = useLiveData('/vehicles/stores');
  const todayDay = useLiveData(`/vehicles/events?date=${today}`, DAY_MS);
  const otherDay = useLiveData(date !== today ? `/vehicles/events?date=${date}` : null);
  const dayEvents = date === today ? todayDay : otherDay;

  const now = Date.now();
  const vehicles = live.data?.vehicles || NONE;
  const byId = useMemo(() => new Map(vehicles.map((v) => [v.id, v])), [vehicles]);
  const selected = byId.get(selectedId);
  const located = vehicles.filter((v) => v.recorded_at).map((vehicle) => ({ vehicle, state: vehicleState(vehicle, now) }));

  const historyId = selectedId ?? vehicles[0]?.id;
  const route = useLiveData(tab === 'history' && historyId ? `/vehicles/${historyId}/route?date=${date}` : null, date === today ? DAY_MS : 0);
  const day = route.data;
  const hasRoute = day?.points.length > 0;

  const showAll = () => {
    setFollowing(false);
    setCamera({ points: located.map(({ vehicle: v }) => [v.latitude, v.longitude]) });
  };

  // The first time the cars are known, show them all
  const isReady = located.length > 0;
  useEffect(() => { if (isReady) showAll(); }, [isReady]); // eslint-disable-line react-hooks/exhaustive-deps

  // A route just opened is shown whole, with the car at its end; a refresh of today's route moves nothing
  const shownRoute = useRef('');
  useEffect(() => {
    const key = tab === 'history' && day ? `${historyId} ${date}` : '';
    if (key === shownRoute.current) return;
    shownRoute.current = key;
    if (!key || day.points.length === 0) return;
    setCursor(day.points.length - 1);
    setCamera({ points: day.points.map((p) => [p.latitude, p.longitude]) });
  }, [tab, day, historyId, date]);

  function openTab(key) {
    setTab(key);
    setFocus(null);
    setFollowing(false);
    sheet.current.showMap();
    if (key === 'live') showAll();
  }

  function selectVehicle(id) {
    if (tab === 'history') return; // the car being replayed
    sheet.current.showMap();
    setTab('live');
    setSelectedId(id);
    const vehicle = byId.get(id);
    if (!vehicle) {
      showAll();
      return;
    }
    if (!vehicle.recorded_at) return;
    setFollowing(true);
    setCamera({ points: [[vehicle.latitude, vehicle.longitude]] });
  }

  function openHistory(id) {
    setSelectedId(id);
    setDate(today);
    openTab('history');
  }

  function chooseVehicle(id) {
    if (tab === 'live') {
      selectVehicle(id);
      return;
    }
    setSelectedId(id);
    setFocus(null);
    sheet.current.raise();
  }

  const focusOn = useCallback((event) => {
    sheet.current.showMap();
    setFocus(event);
    setCamera({ points: [[event.latitude, event.longitude]] });
  }, []);

  const historyEvents = useMemo(() => (day ? [
    ...day.stops.map((e) => ({ type: 'STOP', ...e })),
    ...day.speeding.map((e) => ({ type: 'SPEEDING', ...e })),
    ...day.silences.map((e) => ({ type: 'SILENT', ...e })),
  ].sort((a, b) => a.from.localeCompare(b.from)) : NONE), [day]);

  const events = (dayEvents.data?.events || NONE)
    .filter((e) => matches(e, filter) && (!selectedId || e.vehicle_id === selectedId));

  let onMap = located;
  if (tab === 'history') {
    const vehicle = byId.get(historyId);
    const at = hasRoute && pointAt(day.points, Math.min(cursor, day.points.length - 1));
    onMap = at ? [{ vehicle: { ...vehicle, ...at }, state: at.speed > 0 ? 'MOVING' : 'PARKED' }] : NONE;
  }

  const isLive = !live.error && live.data?.tracking.synced_at && !live.data.tracking.failing && !live.data.tracking.refused;
  const error = live.error || (tab === 'events' && dayEvents.error) || (tab === 'history' && route.error);

  return (
    <div className="vehicles-page" data-no-pull-refresh>
      <section className="vehicles-map" aria-label="Carte des véhicules" style={{ '--covered': `${covered}px` }}>
        <VehiclesMap vehicles={onMap} instant={tab === 'history'} selectedId={selectedId} onSelect={selectVehicle}
          day={tab === 'history' && hasRoute ? day : null} focus={focus} stores={stores.data?.stores || NONE} camera={camera}
          followed={tab === 'live' && following ? selected : null} covered={covered} onDrag={() => setFollowing(false)} />
        {tab === 'live' && isReady && (
          <button type="button" className="map-show-all" onClick={showAll}>Voir tous les véhicules</button>
        )}
      </section>

      <MapSheet ref={sheet} onRest={setCovered} header={(
        <>
          <nav className="vehicles-tabs" aria-label="Suivi des véhicules">
            {TABS.map((t) => (
              <button key={t.key} type="button" aria-current={tab === t.key ? 'page' : undefined} onClick={() => openTab(t.key)}>{t.label}</button>
            ))}
          </nav>
          <VehicleChips all={tab !== 'history'} vehicles={vehicles} now={now} value={tab === 'history' ? historyId : selectedId} onChange={chooseVehicle} />
        </>
      )}>
        {error && <div className="error-banner">{error}</div>}
        {live.data && <TrackingNotice tracking={live.data.tracking} vehicles={vehicles} now={now} />}
        {!live.data && !live.error && <div className="loading-state">Chargement...</div>}
        {live.data?.tracking.configured && !live.data.tracking.refused && vehicles.length === 0 && (
          <div className="loading-state">Lecture des véhicules...</div>
        )}

        {tab === 'live' && vehicles.length > 0 && (
          <>
            <p className="vehicles-summary">{isLive && <strong className="vehicles-live">En direct</strong>} {countStates(vehicles.map((v) => ({ state: vehicleState(v, now) })))}</p>
            <ul className={selected ? 'vehicle-list has-selection' : 'vehicle-list'}>
              {vehicles.map((v) => (
                <VehicleCard key={v.id} vehicle={v} state={vehicleState(v, now)} now={now} today={isCopying(v) ? undefined : todayDay.data?.totals[v.id]}
                  selected={v.id === selectedId} onSelect={() => selectVehicle(v.id === selectedId ? null : v.id)} onHistory={() => openHistory(v.id)}
                  onDriverSaved={(list) => live.setData({ ...live.data, vehicles: list })} />
              ))}
            </ul>
          </>
        )}

        {tab === 'events' && vehicles.length > 0 && (
          <>
            <FocusedEvent events={events} vehicles={byId} focus={focus} onFocus={focusOn} />
            <DayField date={date} onChange={(d) => { setDate(d); setFocus(null); }} />
            <div className="vehicles-filters">
              <VehicleSelect all vehicles={vehicles} value={selectedId} onChange={chooseVehicle} />
              <select className="form-input" aria-label="Type d'événement" value={filter} onChange={(e) => setFilter(e.target.value)}>
                {EVENT_FILTERS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
              </select>
            </div>
            {!dayEvents.data ? (!dayEvents.error && <div className="loading-state">Chargement...</div>)
              : events.length === 0 ? <div className="empty-state"><p className="empty-state-title">Aucun événement</p></div>
                : <VehicleEvents events={events} vehicles={byId} focus={focus} onFocus={focusOn} />}
          </>
        )}

        {tab === 'history' && vehicles.length > 0 && (
          <>
            <FocusedEvent events={historyEvents} focus={focus} onFocus={focusOn} />
            <div className="vehicles-filters">
              <VehicleSelect vehicles={vehicles} value={historyId} onChange={chooseVehicle} />
            </div>
            <DayField date={date} onChange={(d) => { setDate(d); setFocus(null); }} />
            {!day ? (!route.error && <div className="loading-state">Chargement...</div>)
              : !hasRoute ? <div className="empty-state"><p className="empty-state-title">{isCopying(byId.get(historyId)) ? 'Ce jour n\'est pas encore copié' : 'Aucune position ce jour-là'}</p></div>
              : day.points.length === 1 && historyEvents.length === 0 ? <div className="empty-state"><p className="empty-state-title">Le véhicule n'a pas bougé ce jour-là</p></div> : (
                <>
                  <RoutePlayback points={day.points} cursor={cursor} onChange={setCursor} />
                  <dl className="day-totals">
                    <div><dt>Distance</dt><dd>{formatKm(day.totals.distance_m)}</dd></div>
                    <div><dt>Conduite</dt><dd>{formatDuration(day.totals.driving_ms)}</dd></div>
                    <div><dt>Arrêts</dt><dd>{day.totals.stops}</dd></div>
                    <div><dt>Temps à l'arrêt</dt><dd>{formatDuration(day.totals.stopped_ms)}</dd></div>
                    <div><dt>Vitesse max</dt><dd>{day.totals.max_speed} km/h</dd></div>
                    <div><dt>Vitesse moyenne</dt><dd>{day.totals.average_speed} km/h</dd></div>
                    <div><dt>Moteur allumé</dt><dd>{formatDuration(day.totals.engine_ms)}</dd></div>
                    <div><dt>Moteur au ralenti</dt><dd>{formatDuration(day.totals.idling_ms)}</dd></div>
                  </dl>
                  <VehicleEvents events={historyEvents} focus={focus} onFocus={focusOn} />
                </>
              )}
          </>
        )}
      </MapSheet>
    </div>
  );
}

export default VehiclesPage;
