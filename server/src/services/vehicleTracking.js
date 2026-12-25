const { EventEmitter } = require('events');
const gpsServer = require('./gpsServer');
const { findPlace } = require('./places');
const vehicleModel = require('../models/vehicle');

const ROUND_MS = 15_000;
const WATCHED_ROUND_MS = 5_000; // while a page shows the cars: they send a position about every 10 s
const HOLD_MS = 20_000; // how long a page's request waits for news
const WATCHED_FOR_MS = 30_000; // after a page's last request
const MAX_WAIT_MS = 5 * 60_000; // between two tries while the platform is down
const LIST_EVERY_MS = 10 * 60_000;
const ROUTES_PER_ROUND = 3; // one in the shorter rounds, which is the same pace
const PLACE_STEP_M = 150;
const PLACE_EVERY_MS = 15_000; // OpenStreetMap is free and asks not to be called often
const PLACE_PAUSE_MS = 60_000; // after a failed lookup

// version: changes with everything the pages show. Starts from the clock, so that no two runs of the server share one
const status = { configured: gpsServer.isConfigured, synced_at: null, failing: false, refused: false, version: Date.now() };
const news = new EventEmitter().setMaxListeners(0);

let listedAt = 0;
let failures = 0;
let nextPlaceAt = 0;
let lastPositions = '';
let watchedAt = 0;
let startedAt = 0; // of the last round
let timer = null; // of the next round, null during one

const isWatched = () => Date.now() - watchedAt < WATCHED_FOR_MS;

/** Something the pages show has changed: answer those waiting. */
function announce() {
  status.version += 1;
  news.emit('change');
}

/** Name where one vehicle is. */
async function namePlace() {
  if (Date.now() < nextPlaceAt) return;
  nextPlaceAt = Date.now() + PLACE_EVERY_MS;
  try {
    const vehicle = await vehicleModel.nextWithoutPlace(PLACE_STEP_M);
    if (!vehicle) return;
    await vehicleModel.savePlace(vehicle, await findPlace(vehicle));
    announce();
  } catch (err) {
    nextPlaceAt = Date.now() + PLACE_PAUSE_MS;
    console.error('[gps] Place names paused:', err.message);
  }
}

async function sync() {
  if (Date.now() - listedAt > LIST_EVERY_MS) {
    await vehicleModel.saveVehicles(await gpsServer.fetchVehicles());
    listedAt = Date.now();
    lastPositions = ''; // a vehicle just added has none saved yet
  }
  const positions = await gpsServer.fetchPositions();
  status.synced_at = new Date();
  if (JSON.stringify(positions) !== lastPositions) {
    await vehicleModel.savePositions(positions);
    lastPositions = JSON.stringify(positions);
    announce();
  }
  namePlace(); // not waited for: a slow answer must not hold the cars back

  const routes = isWatched() ? 1 : ROUTES_PER_ROUND;
  for (let i = 0; i < routes; i += 1) {
    const missing = await vehicleModel.nextMissingRoute();
    if (!missing) break;
    await vehicleModel.saveRoute(missing, await gpsServer.fetchRoute(missing.tracker_id, missing.from, missing.until));
    announce();
  }
}

async function loop() {
  timer = null;
  startedAt = Date.now();
  const before = `${status.failing} ${status.refused}`;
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
  if (`${status.failing} ${status.refused}` !== before) announce();
  if (!status.refused) plan(failures ? Math.min(ROUND_MS * 2 ** failures, MAX_WAIT_MS) : isWatched() ? WATCHED_ROUND_MS : ROUND_MS);
}

/** Start the next round `ms` after the start of the last one. */
function plan(ms) {
  clearTimeout(timer);
  timer = setTimeout(loop, Math.max(0, startedAt + ms - Date.now())).unref();
}

/**
 * For a page showing the cars: resolves once something newer than the version it has is known, or after
 * HOLD_MS without news. The first page to open brings the next round forward, except while the platform is down.
 */
async function waitForNews(since) {
  const isFirst = !isWatched();
  watchedAt = Date.now();
  if (isFirst && timer && !failures) plan(WATCHED_ROUND_MS);
  if (since !== status.version) return;
  await new Promise((resolve) => {
    const done = () => {
      clearTimeout(held);
      news.off('change', done);
      resolve();
    };
    const held = setTimeout(done, HOLD_MS);
    news.on('change', done);
  });
}

/** Copy the vehicles' positions from the GPS platform for as long as the server runs. */
function startVehicleTracking() {
  if (!gpsServer.isConfigured) {
    console.log('[gps] GPS_URL, GPS_USERNAME and GPS_PASSWORD are not all set: vehicle tracking is off');
    return;
  }
  loop();
}

module.exports = { startVehicleTracking, waitForNews, announce, status };
