const { validationResult } = require('express-validator');
const vehicleModel = require('../models/vehicle');
const clientModel = require('../models/client');
const userModel = require('../models/user');
const tracking = require('../services/vehicleTracking');
const { loadDay, loadVehicles } = require('../services/vehicleReport');

function invalid(req, res) {
  const errors = validationResult(req);
  if (errors.isEmpty()) return false;
  res.status(400).json({ error: errors.array()[0].msg });
  return true;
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
