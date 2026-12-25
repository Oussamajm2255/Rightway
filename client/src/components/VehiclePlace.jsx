import { STATES, describePlace } from '../lib/vehicles';

const ZOOM = 15;
const TILE = 256;
const REACH = { left: 200, right: 80, y: 90 }; // pixels to fill around the car

/** Position on OpenStreetMap's grid, in tiles. */
function tilePosition({ latitude, longitude }) {
  const count = 2 ** ZOOM;
  const lat = (latitude * Math.PI) / 180;
  return {
    x: ((longitude + 180) / 360) * count,
    y: ((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * count,
  };
}

function tilesAround({ x, y }) {
  const tiles = [];
  for (let col = Math.floor(x - REACH.left / TILE); col <= Math.floor(x + REACH.right / TILE); col += 1) {
    for (let row = Math.floor(y - REACH.y / TILE); row <= Math.floor(y + REACH.y / TILE); row += 1) tiles.push({ col, row });
  }
  return tiles;
}

/** Where a car is, in words, over a small live map of the spot. */
function VehiclePlace({ vehicle, state }) {
  const { title, street, note } = describePlace(vehicle, state);
  const centre = tilePosition(vehicle);
  return (
    <span className={`vehicle-place ${STATES[state].className}`}>
      <span className="vehicle-place-map" aria-hidden="true">
        {tilesAround(centre).map(({ col, row }) => (
          <img key={`${col}/${row}`} src={`https://tile.openstreetmap.org/${ZOOM}/${col}/${row}.png`} alt="" draggable="false"
            style={{ transform: `translate(${(col - centre.x) * TILE}px, ${(row - centre.y) * TILE}px)` }} />
        ))}
      </span>
      <span className="vehicle-place-dot" aria-hidden="true">
        {state === 'MOVING' && (
          <svg viewBox="0 0 24 24" fill="currentColor" style={{ transform: `rotate(${vehicle.heading}deg)` }}><path d="M12 3l7 17-7-4-7 4z" /></svg>
        )}
      </span>
      <span className="vehicle-place-title">{title}</span>
      {street && <span className="vehicle-place-street">{street}</span>}
      {note && <span className="vehicle-place-note">{note}</span>}
    </span>
  );
}

export default VehiclePlace;
