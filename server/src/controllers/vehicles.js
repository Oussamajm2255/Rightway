const { validationResult } = require('express-validator');
const vehicleModel = require('../models/vehicle');
const clientModel = require('../models/client');
const visitModel = require('../models/clientVisit');
const userModel = require('../models/user');
const tracking = require('../services/vehicleTracking');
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

function invalid(req, res) {
  const errors = validationResult(req);
  if (errors.isEmpty()) return false;
  res.status(400).json({ error: errors.array()[0].msg });
  return true;
}

/** Every vehicle with its last position, and the store it is parked at. */
async function loadVehicles() {
  const [vehicles, stores] = await Promise.all([vehicleModel.findAll(), clientModel.findPositions()]);
  return vehicles.map((v) => ({ ...v, store: v.still_since ? storeAt(v, stores) : null }));
}

/** GET /api/vehicles?since=<tracking.version> — with `since`, answers as soon as there is something newer. */
async function listVehicles(req, res) {
  try {
    if (invalid(req, res)) return;
    await tracking.waitForNews(req.query.since);
    if (res.destroyed) return; // the page was closed meanwhile
    const status = { ...tracking.status }; // read before the cars: news in between is sent next time
    res.json({ vehicles: await loadVehicles(), tracking: status });
  } catch (err) {
    console.error('listVehicles error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/** GET /api/vehicles/stores — registered stores, for the map. */
async function listStores(_req, res) {
  try {
    res.json({ stores: await clientModel.findPositions() });
  } catch (err) {
    console.error('listStores error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/** GET /api/vehicles/events?date=2026-12-25 — the day of every vehicle, latest event first. */
async function listEvents(req, res) {
  try {
    if (invalid(req, res)) return;
    const [vehicles, dayOf] = await Promise.all([vehicleModel.findAll(), loadDay(req.query.date, null)]);
    const events = [];
    const totals = {};
    for (const vehicle of vehicles) {
      const day = dayOf(vehicle.id);
      totals[vehicle.id] = day.totals;
      const add = (type, list) => list.forEach((e) => events.push({ type, vehicle_id: vehicle.id, ...e }));
      add('STOP', day.stops);
      add('SPEEDING', day.speeding);
      add('SILENT', day.silences);
    }
    events.sort((a, b) => b.from - a.from);
    res.json({ events, totals });
  } catch (err) {
    console.error('listEvents error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/** GET /api/vehicles/:id/route?date=2026-12-25 — one vehicle's route, stops and totals. */
async function getRoute(req, res) {
  try {
    if (invalid(req, res)) return;
    const dayOf = await loadDay(req.query.date, req.params.id);
    res.json(dayOf(req.params.id));
  } catch (err) {
    console.error('getRoute error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

/** PUT /api/vehicles/:id/driver — { driver_id } or null for nobody. */
async function setDriver(req, res) {
  try {
    if (invalid(req, res)) return;
    const driver_id = req.body.driver_id ?? null;
    if (driver_id && !(await userModel.findById(driver_id))) {
      return res.status(404).json({ error: 'Conducteur introuvable.' });
    }
    if (!(await vehicleModel.setDriver(req.params.id, driver_id))) {
      return res.status(404).json({ error: 'Véhicule introuvable.' });
    }
    tracking.announce();
    res.json({ vehicles: await loadVehicles() });
  } catch (err) {
    console.error('setDriver error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

module.exports = { listVehicles, listStores, listEvents, getRoute, setDriver };
