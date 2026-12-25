import { formatDuration, vehicleName } from '../lib/vehicles';
import { formatTime } from '../lib/utils';

const duration = (event) => new Date(event.until) - new Date(event.from);

function StopStore({ event }) {
  if (event.visits.length > 0) {
    const names = [...new Set(event.visits.map((v) => v.client_name))].join(', ');
    return <span className="badge badge-ok">Ticket scanné : {names}</span>;
  }
  if (event.unscanned_store) return <span className="badge badge-status-warning">Ticket non scanné : {event.unscanned_store}</span>;
  return null;
}

const TITLES = {
  STOP: (e) => (e.ongoing ? `À l'arrêt depuis ${formatDuration(Date.now() - new Date(e.from))}` : `Arrêt de ${formatDuration(duration(e))}`),
  SPEEDING: (e) => `Vitesse élevée : ${e.speed} km/h`,
  SILENT: (e) => `Sans nouvelles pendant ${formatDuration(duration(e))}`,
};

/** One event in words: a stop, a speeding or a silence. */
export function VehicleEvent({ event, vehicle }) {
  const from = formatTime(event.from);
  const until = formatTime(event.until);
  return (
    <span className="vehicle-event-text">
      <span className="vehicle-event-time">{event.ongoing ? `Depuis ${from}` : from === until ? from : `${from} – ${until}`}</span>
      <strong>{TITLES[event.type](event)}</strong>
      {vehicle && <span>{vehicleName(vehicle).model} {vehicleName(vehicle).plate}{vehicle.driver_name && ` · ${vehicle.driver_name}`}</span>}
      {event.type === 'STOP' && <StopStore event={event} />}
    </span>
  );
}

const isSame = (a, b) => a && b && a.from === b.from && a.type === b.type && a.vehicle_id === b.vehicle_id;

/** On a phone, the event shown on the map, with the ones before and after it: the list itself is out of sight. */
export function FocusedEvent({ events, vehicles, focus, onFocus }) {
  const index = events.findIndex((e) => isSame(e, focus));
  if (index < 0) return null;
  const goTo = (i) => () => onFocus(events[i]);
  const showInList = () => document.querySelector('.vehicle-event[aria-pressed="true"]').scrollIntoView({ block: 'center', behavior: 'smooth' });
  return (
    <div className="focused-event">
      <VehicleEvent event={events[index]} vehicle={vehicles?.get(events[index].vehicle_id)} />
      <div className="focused-event-actions">
        <button type="button" className="btn btn-secondary btn-sm" aria-label="Événement précédent" disabled={index === 0} onClick={goTo(index - 1)}>‹</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={showInList}>Liste ({index + 1}/{events.length})</button>
        <button type="button" className="btn btn-secondary btn-sm" aria-label="Événement suivant" disabled={index === events.length - 1} onClick={goTo(index + 1)}>›</button>
      </div>
    </div>
  );
}

/** vehicles: Map by id, to name the car on each line. Without it, stops are numbered like on the map. */
function VehicleEvents({ events, vehicles, focus, onFocus }) {
  let stopNumber = 0;
  return (
    <ul className="vehicle-events">
      {events.map((event) => {
        if (event.type === 'STOP') stopNumber += 1;
        return (
          <li key={`${event.type}-${event.vehicle_id}-${event.from}`}>
            <button type="button" className={`vehicle-event ${event.type.toLowerCase()}`} aria-pressed={Boolean(isSame(event, focus))} onClick={() => onFocus(event)}>
              <span className="vehicle-event-mark" aria-hidden="true">
                {event.type === 'STOP' ? (vehicles ? 'P' : stopNumber) : '!'}
              </span>
              <VehicleEvent event={event} vehicle={vehicles?.get(event.vehicle_id)} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export default VehicleEvents;
