import { useEffect, useRef } from 'react';
import { STATES, shortName, vehicleState } from '../lib/vehicles';

/** One tap to any car, by its driver's first name. all: also offer every car (null). */
function VehicleChips({ vehicles, now, value, all, onChange }) {
  const row = useRef(null);

  // The chosen car stays in sight, also when it was tapped on the map
  useEffect(() => {
    const chip = row.current.querySelector('[aria-pressed="true"]');
    if (chip) row.current.scrollTo({ left: chip.offsetLeft - (row.current.clientWidth - chip.offsetWidth) / 2, behavior: 'smooth' });
  }, [value]);

  return (
    <div className="vehicle-chips" role="group" aria-label="Choisir un véhicule" ref={row}>
      {all && <button type="button" aria-pressed={!value} onClick={() => onChange(null)}>Tous</button>}
      {vehicles.map((v) => (
        <button key={v.id} type="button" className={STATES[vehicleState(v, now)].className} aria-pressed={v.id === value}
          onClick={() => onChange(v.id)}>{shortName(v)}</button>
      ))}
    </div>
  );
}

export default VehicleChips;
