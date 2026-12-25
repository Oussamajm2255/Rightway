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
  STOP: (e) => `Arrêt de ${formatDuration(duration(e))}`,
  SPEEDING: (e) => `Vitesse élevée : ${e.speed} km/h`,
  SILENT: (e) => `Sans nouvelles pendant ${formatDuration(duration(e))}`,
};

/** One event in words: a stop, a speeding or a silence. */
export function VehicleEvent({ event, vehicle }) {
  const from = formatTime(event.from);
  const until = formatTime(event.until);
  return (
    <span className="vehicle-event-text">
      <span className="vehicle-event-time">{from === until ? from : `${from} – ${until}`}</span>
      <strong>{TITLES[event.type](event)}</strong>
      {vehicle && <span>{vehicleName(vehicle).model} {vehicleName(vehicle).plate}{vehicle.driver_name && ` · ${vehicle.driver_name}`}</span>}
      {event.type === 'STOP' && <StopStore event={event} />}
    </span>
  );
}

/** vehicles: Map by id, to name the car on each line. Without it, stops are numbered like on the map. */
function VehicleEvents({ events, vehicles, focus, onFocus }) {
  let stopNumber = 0;
  return (
    <ul className="vehicle-events">
      {events.map((event) => {
        if (event.type === 'STOP') stopNumber += 1;
        const isFocused = focus && focus.from === event.from && focus.type === event.type && focus.vehicle_id === event.vehicle_id;
        return (
          <li key={`${event.type}-${event.vehicle_id}-${event.from}`}>
            <button type="button" className={`vehicle-event ${event.type.toLowerCase()}`} aria-pressed={Boolean(isFocused)} onClick={() => onFocus(event)}>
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
