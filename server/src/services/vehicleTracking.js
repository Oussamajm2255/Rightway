const gpsServer = require('./gpsServer');
const { findPlace } = require('./places');
const vehicleModel = require('../models/vehicle');

const ROUND_MS = 15_000;
const MAX_WAIT_MS = 5 * 60_000; // between two tries while the platform is down
const LIST_EVERY_MS = 10 * 60_000;
const ROUTES_PER_ROUND = 3; // the platform's own page asks for more than this
const PLACE_STEP_M = 150;
const PLACE_PAUSE_MS = 60_000; // after a failed lookup

const status = { configured: gpsServer.isConfigured, synced_at: null, failing: false, refused: false };

let listedAt = 0;
let failures = 0;
let placesPausedUntil = 0;

/** Name where one vehicle is, per round: OpenStreetMap is free and asks not to be called often. */
async function namePlace() {
  if (Date.now() < placesPausedUntil) return;
  const vehicle = await vehicleModel.nextWithoutPlace(PLACE_STEP_M);
  if (!vehicle) return;
  try {
    await vehicleModel.savePlace(vehicle, await findPlace(vehicle));
  } catch (err) {
    placesPausedUntil = Date.now() + PLACE_PAUSE_MS;
    console.error('[gps] Place names paused:', err.message);
  }
}

async function sync() {
  if (Date.now() - listedAt > LIST_EVERY_MS) {
    await vehicleModel.saveVehicles(await gpsServer.fetchVehicles());
    listedAt = Date.now();
  }
  await vehicleModel.savePositions(await gpsServer.fetchPositions());
  status.synced_at = new Date();
  await namePlace();

  for (let i = 0; i < ROUTES_PER_ROUND; i += 1) {
    const missing = await vehicleModel.nextMissingRoute();
    if (!missing) break;
    await vehicleModel.saveRoute(missing, await gpsServer.fetchRoute(missing.tracker_id, missing.from, missing.until));
  }
}

async function loop() {
  try {
    await sync();
    if (failures) console.log('[gps] Connection restored');
    failures = 0;
  } catch (err) {
    failures += 1;
    console.error(`[gps] Sync failed (${failures}):`, err.message);
    status.refused = err instanceof gpsServer.LoginRefused;
  }
  status.failing = failures > 0;
  if (!status.refused) setTimeout(loop, Math.min(ROUND_MS * 2 ** failures, MAX_WAIT_MS)).unref();
}

/** Copy the vehicles' positions from the GPS platform for as long as the server runs. */
function startVehicleTracking() {
  if (!gpsServer.isConfigured) {
    console.log('[gps] GPS_URL, GPS_USERNAME and GPS_PASSWORD are not all set: vehicle tracking is off');
    return;
  }
  loop();
}

module.exports = { startVehicleTracking, status };
