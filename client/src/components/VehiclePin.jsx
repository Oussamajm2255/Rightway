import { useRef } from 'react';
import doblo from '../assets/doblo.svg';
import fiorino from '../assets/fiorino.svg';
import { STATES, shortName, vehicleName } from '../lib/vehicles';

// Widths to scale: a Doblo is longer than a Fiorino, which also stands for any other small van
const FIORINO = { src: fiorino, width: 62 };
const DOBLO = { src: doblo, width: 69 };

const DETAILS = {
  MOVING: (vehicle) => `${vehicle.speed} km/h`,
  IDLE: () => 'Moteur allumé',
  PARKED: () => 'À l\'arrêt',
  SILENT: () => 'Sans nouvelles',
};

/** A car on the map: its model seen from the side, an arrow for its direction, and its driver's name. */
function VehiclePin({ vehicle, state, selected }) {
  const { model, plate } = vehicleName(vehicle);
  const { src, width } = /doblo/i.test(model) ? DOBLO : FIORINO;

  // Drawn facing east. Going straight north or south, it keeps the side it had
  const facesWest = useRef(false);
  const east = Math.sin((vehicle.heading * Math.PI) / 180);
  if (Math.abs(east) > 0.2) facesWest.current = east < 0;

  const isMoving = state === 'MOVING';
  const goesSouth = isMoving && vehicle.heading > 125 && vehicle.heading < 235; // the arrow is where the name goes

  return (
    <div className={`vehicle-pin ${STATES[state].className}${selected ? ' selected' : ''}`}>
      <span className="vehicle-pin-ring" />
      {isMoving && <span className="vehicle-pin-arrow" style={{ transform: `rotate(${vehicle.heading}deg)` }} />}
      <img src={src} width={width} alt="" draggable="false" className={facesWest.current ? 'west' : undefined} />
      <span className={goesSouth ? 'vehicle-pin-label above' : 'vehicle-pin-label'}>
        <strong className="vehicle-pin-name">{vehicle.driver_name || plate || model}</strong>
        <strong className="vehicle-pin-short">{shortName(vehicle)}</strong>
        <span>{model} · {DETAILS[state](vehicle)}</span>
      </span>
    </div>
  );
}

export default VehiclePin;
