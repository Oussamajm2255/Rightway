const vehicleModel = require('../models/vehicle');
const clientModel = require('../models/client');
const visitModel = require('../models/clientVisit');
const { summarizeDay } = require('../utils/vehicleDay');
const { distanceInMeters } = require('../utils/distance');

const AT_STORE_M = 120;       // the car is parked in the street, not in the shop
const WALKING_M = 300;        // several shops can be visited on foot from one stop
const SCAN_MARGIN_MS = 10 * 60_000;
const VISIT_MIN_MS = 3 * 60_000; // a shorter stop in front of a store is traffic

/** The registered store at the car's door, if there is one. */
function storeAt(point, stores) {
  let nearest = null;
  let best = AT_STORE_M;
  for (const store of stores) {
    const meters = distanceInMeters(point, store);
    if (meters <= best) { best = meters; nearest = store.name; }
  }
  return nearest;
}

const lasted = (stop) => stop.until - stop.from;

/**
 * Which stores the stops of one car were for: those scanned, or else the nearest one, not scanned.
 * A car moved a little during a visit makes several stops: the scan is shown once, on the closest in time,
 * and a store without a scan once, on the longest.
 */
function describeStops(stops, wasThere, stores, visits) {
  const away = (stop, visit) => Math.max(stop.from - visit.visited_at, visit.visited_at - stop.until, 0);
  const scansNear = (stop) => visits.filter((v) => away(stop, v) <= SCAN_MARGIN_MS && distanceInMeters(stop, v) <= WALKING_M);
  const near = new Map(stops.map((stop) => [stop, scansNear(stop)]));

  const scans = new Map(stops.map((stop) => [stop, []]));
  for (const visit of visits) {
    const [stop] = stops.filter((s) => near.get(s).includes(visit)).sort((a, b) => away(a, visit) - away(b, visit) || lasted(b) - lasted(a));
    if (stop) scans.get(stop).push(visit);
  }

  const done = new Set([...scans.values()].flat().map((v) => v.client_name));
  const unscanned = new Map();
  for (const stop of [...stops].sort((a, b) => lasted(b) - lasted(a))) {
    if (stop === wasThere || lasted(stop) < VISIT_MIN_MS || near.get(stop).length) continue;
    const store = storeAt(stop, stores);
    if (!store || done.has(store)) continue;
    done.add(store);
    unscanned.set(stop, store);
  }

  return stops.map((stop) => ({
    ...stop,
    visits: scans.get(stop).map(({ client_name, commercial_name, visited_at }) => ({ client_name, commercial_name, visited_at })),
    unscanned_store: unscanned.get(stop) || null,
  }));
}

/** The day of one vehicle, or of all of them: returns a function from vehicle id to its day. */
async function loadDay(date, vehicleId) {
  const [days, stores, visits] = await Promise.all([
    vehicleModel.findDay(date, vehicleId), clientModel.findPositions(), visitModel.findPositionsOfDay(date),
  ]);
  return (id) => {
    const day = summarizeDay(days.get(id) || { positions: [] });
    const [first] = day.points;
    const wasThere = day.stops.find((s) => s.from === first.recorded_at); // parked since the day before, not a visit
    return { ...day, stops: describeStops(day.stops, wasThere, stores, visits) };
  };
}

/** Every vehicle with its last position, and the store it is parked at. */
async function loadVehicles() {
  const [vehicles, stores] = await Promise.all([vehicleModel.findAll(), clientModel.findPositions()]);
  return vehicles.map((v) => ({ ...v, store: v.still_since ? storeAt(v, stores) : null }));
}

module.exports = { loadDay, loadVehicles };
