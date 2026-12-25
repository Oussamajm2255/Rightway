const { distanceInMeters } = require('./distance');

const STILL_KMH = 5;
const SPEEDING_KMH = 110; // highest limit on Tunisian roads
const STOP_RADIUS_M = 80;
const STOP_MIN_MS = 3 * 60_000;      // shorter ones are traffic lights
const SILENT_MIN_MS = 30 * 60_000;   // without a position, and found elsewhere
const SAME_EPISODE_MS = 2 * 60_000;
const IMPOSSIBLE_KMH = 200;

const isStill = (p) => p.speed <= STILL_KMH;

/** Drop GPS jumps: points no car could have reached in the time since the last one. */
function withoutJumps(positions) {
  const kept = [];
  for (const p of positions) {
    const last = kept[kept.length - 1];
    const meters = last ? distanceInMeters(last, p) : 0;
    const hours = last ? (p.recorded_at - last.recorded_at) / 3_600_000 : 0;
    if (meters < 500 || meters / 1000 <= IMPOSSIBLE_KMH * hours) kept.push(p);
  }
  return kept;
}

/** From the first point without speed to the first one further than the radius: parking manoeuvres are included. */
function findStops(points, ends) {
  const stops = [];
  let stop = null;
  for (const p of points) {
    if (stop && distanceInMeters(stop, p) > STOP_RADIUS_M) {
      stop.until = p.recorded_at;
      stop = null;
    }
    if (!stop && isStill(p)) {
      stop = { from: p.recorded_at, until: ends, latitude: p.latitude, longitude: p.longitude };
      stops.push(stop);
    }
  }
  return stops.filter((s) => s.until - s.from >= STOP_MIN_MS);
}

function findSpeeding(points) {
  const episodes = [];
  for (const p of points) {
    if (p.speed <= SPEEDING_KMH) continue;
    const last = episodes[episodes.length - 1];
    if (last && p.recorded_at - last.until <= SAME_EPISODE_MS) {
      last.until = p.recorded_at;
      last.speed = Math.max(last.speed, p.speed);
    } else {
      episodes.push({ from: p.recorded_at, until: p.recorded_at, speed: p.speed, latitude: p.latitude, longitude: p.longitude });
    }
  }
  return episodes;
}

/** One vehicle's day from its positions: points for the map, stops, speeding, silences and totals. */
function summarizeDay({ positions, ends }) {
  const points = withoutJumps(positions);
  const stops = findStops(points, ends);
  const silences = [];
  let meters = 0;
  let drivingMs = 0;
  let idlingMs = 0;

  points.forEach((a, i) => {
    const b = points[i + 1];
    const elapsed = (b ? b.recorded_at : ends) - a.recorded_at;
    if (a.ignition && stops.some((s) => a.recorded_at >= s.from && a.recorded_at < s.until)) idlingMs += elapsed;
    if (!b) return;
    const step = distanceInMeters(a, b);
    const drifting = isStill(a) && isStill(b) && step <= STOP_RADIUS_M;
    if (!drifting) meters += step;
    if (elapsed >= SILENT_MIN_MS && step > STOP_RADIUS_M) {
      if (!isStill(a)) silences.push({ from: a.recorded_at, until: b.recorded_at, latitude: a.latitude, longitude: a.longitude });
    } else if (!isStill(a)) {
      drivingMs += elapsed;
    }
  });

  return {
    points,
    stops,
    speeding: findSpeeding(points),
    silences,
    totals: {
      distance_m: Math.round(meters),
      driving_min: Math.round(drivingMs / 60_000),
      idling_min: Math.round(idlingMs / 60_000),
      max_speed: points.reduce((max, p) => Math.max(max, p.speed), 0),
      stops: stops.length,
    },
  };
}

module.exports = { summarizeDay, STILL_KMH };
