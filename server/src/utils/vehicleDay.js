const { distanceInMeters, exactMeters } = require('./distance');

// Stops, drives and totals are counted by the GPS platform's own rules, found by comparing with its answers:
// the same day must show the same numbers in both.
const STILL_KMH = 6;
const STOP_MIN_MS = 60_000; // a stop lasts longer than this
const SPEEDING_KMH = 110; // highest limit on Tunisian roads
const SAME_PLACE_M = 80;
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

/** Every halt as [first, last], positions in `points`: from the first point without speed to the next one with speed. */
function findHalts(points) {
  const halts = [];
  let first = null;
  points.forEach((p, i) => {
    if (isStill(p)) {
      first ??= i;
    } else if (first !== null) {
      halts.push([first, i]);
      first = null;
    }
  });
  if (first !== null) halts.push([first, points.length - 1]);
  return halts;
}

/** Between the stops. The metres of a stop, where the position drifts, count with the drive after it. */
function findDrives(points, stops) {
  const drives = [];
  let from = 0;
  let leaves = 0;
  for (const [first, last] of [...stops, [points.length - 1, null]]) {
    if (first > leaves) {
      const driven = points.slice(from, first + 1);
      const meters = driven.reduce((total, p, i) => total + (i ? exactMeters(driven[i - 1], p) : 0), 0);
      const km = Math.round(meters / 10) / 100;
      const ms = points[first].recorded_at - points[leaves].recorded_at;
      const top = Math.max(...driven.map((p) => p.speed));
      drives.push({ km, ms, average: Math.min(top, Math.floor(km / (ms / 3_600_000))) });
    }
    from = first;
    leaves = last;
  }
  return drives;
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

const sum = (values) => values.reduce((total, value) => total + value, 0);

/**
 * One vehicle's day from its positions: points for the map, stops, speeding, silences and totals.
 * `before` is where it already was when the day began: all there is to show when it has not moved.
 * `ends` is given while the day goes on: the car is still where it stopped, at least until then.
 */
function summarizeDay({ before = null, positions, ends = null }) {
  const points = withoutJumps(positions);
  const halts = findHalts(points);
  const isStop = ([first, last]) => points[last].recorded_at - points[first].recorded_at > STOP_MIN_MS;
  const counted = halts.filter(isStop);
  const drives = findDrives(points, counted);

  const stops = halts.map(([first, last]) => {
    const { recorded_at: from, latitude, longitude } = points[first];
    const ongoing = Boolean(ends) && last === points.length - 1 && isStill(points[last]);
    return { from, until: ongoing ? ends : points[last].recorded_at, latitude, longitude, ongoing };
  }).filter((s) => s.until - s.from > STOP_MIN_MS);

  const silences = [];
  let engineMs = 0;
  let idlingMs = 0;
  points.forEach((b, i) => {
    if (i === 0) return;
    const a = points[i - 1];
    const elapsed = b.recorded_at - a.recorded_at;
    if (a.ignition && b.ignition) {
      engineMs += elapsed;
      if (counted.some(([first, last]) => i > first && i <= last)) idlingMs += elapsed;
    }
    if (elapsed >= SILENT_MIN_MS && !isStill(a) && distanceInMeters(a, b) > SAME_PLACE_M) {
      silences.push({ from: a.recorded_at, until: b.recorded_at, latitude: a.latitude, longitude: a.longitude });
    }
  });

  return {
    points: points.length || !before ? points : [before],
    stops,
    speeding: findSpeeding(points),
    silences,
    totals: {
      distance_m: Math.round(sum(drives.map((d) => d.km)) * 1000),
      driving_ms: sum(drives.map((d) => d.ms)),
      stopped_ms: sum(counted.map(([first, last]) => points[last].recorded_at - points[first].recorded_at)),
      engine_ms: engineMs,
      idling_ms: idlingMs,
      max_speed: Math.max(0, ...points.map((p) => p.speed)),
      average_speed: drives.length ? Math.floor(sum(drives.map((d) => d.average)) / drives.length) : 0,
      stops: counted.length,
    },
  };
}

module.exports = { summarizeDay };
