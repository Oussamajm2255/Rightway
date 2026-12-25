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

/** Which stores a stop was for: those scanned during it, or else the nearest one, not scanned. */
function describeStop(stop, stores, visits) {
  const scanned = visits.filter((v) => {
    const time = v.visited_at.getTime();
    return time >= stop.from - SCAN_MARGIN_MS && time <= stop.until.getTime() + SCAN_MARGIN_MS
      && distanceInMeters(stop, v) <= WALKING_M;
  }).map(({ client_name, commercial_name, visited_at }) => ({ client_name, commercial_name, visited_at }));

  return { ...stop, visits: scanned, unscanned_store: scanned.length ? null : storeAt(stop, stores) };
}

async function loadDay(date, vehicleId) {
  const [days, stores, visits] = await Promise.all([
    vehicleModel.findDay(date, vehicleId), clientModel.findPositions(), visitModel.findPositionsOfDay(date),
  ]);
  return (id) => {
    const day = summarizeDay(days.get(id) || { positions: [] });
    const [first] = day.points;
    const stops = day.stops.map((stop) => {
      const wasThere = stop.from === first.recorded_at; // parked since the day before, not a visit
      return describeStop(stop, wasThere ? [] : stores, visits);
    });
    return { ...day, stops };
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

/** GET /api/vehicles */
async function listVehicles(_req, res) {
  try {
    res.json({ vehicles: await loadVehicles(), tracking: tracking.status });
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
    res.json({ vehicles: await loadVehicles() });
  } catch (err) {
    console.error('setDriver error:', err);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}

module.exports = { listVehicles, listStores, listEvents, getRoute, setDriver };
