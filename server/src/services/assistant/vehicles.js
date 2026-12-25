const vehicleModel = require('../../models/vehicle');
const { loadDay } = require('../vehicleReport');
const { findPlace } = require('../places');
const { distanceInMeters } = require('../../utils/distance');
const { day, time, placeName } = require('./format');

const SAME_PLACE_M = 150;
const DAYS_AT_ONCE = 5;
const PLACE_EVERY_MS = 1100; // OpenStreetMap's limit: one request a second
const NIGHT_HOUR = 2; // parked at 2 in the morning: that is where the car sleeps

const HOUR_MS = 3_600_000;
const PAST_DAY_MS = 30 * 60_000;
const TODAY_MS = 30_000;
const KEPT_DAYS = 40;

function daysBetween(from, to) {
  const days = [];
  for (let d = new Date(`${from}T12:00:00Z`); day(d) <= to; d = new Date(d.getTime() + 24 * HOUR_MS)) days.push(day(d));
  return days;
}

const hourOf = (date) => Number(time(date).slice(0, 2));

/** What the assistant needs of a day, without its thousands of points. */
function summarize(report) {
  const { points, totals, stops, speeding, silences } = report;
  // On the road between 23:00 and 04:00
  const night = points.filter((p) => p.speed > 20 && (hourOf(p.recorded_at) >= 23 || hourOf(p.recorded_at) < 4));
  return {
    totals, stops, speeding, silences,
    left_at: points.find((p) => p.speed > 6)?.recorded_at || null,
    night: night.length >= 10 ? { from: night[0].recorded_at, until: night.at(-1).recorded_at } : null,
  };
}

const summaries = new Map(); // date -> { at, days: promise of a Map by vehicle id }

/** The day of every vehicle. Past days are kept a while: reading weeks of positions takes seconds. */
function findSummaries(date, vehicles) {
  const known = summaries.get(date);
  const isPast = date < day();
  if (known && Date.now() - known.at < (isPast ? PAST_DAY_MS : TODAY_MS)) return known.days;
  const days = loadDay(date, null).then((dayOf) => new Map(vehicles.flatMap((v) => {
    const report = dayOf(v.id);
    return report.points.length ? [[v.id, summarize(report)]] : [];
  })));
  summaries.set(date, { at: Date.now(), days });
  days.catch(() => summaries.delete(date));
  if (summaries.size > KEPT_DAYS) summaries.delete(summaries.keys().next().value);
  return days;
}

/** [{ date, vehicle, day }] for every vehicle and day of the period that has news. */
async function findDays({ from, to, vehicle_id = null }) {
  const vehicles = await vehicleModel.findAll();
  const dates = daysBetween(from, to);
  const found = [];
  for (let i = 0; i < dates.length; i += DAYS_AT_ONCE) {
    const batch = dates.slice(i, i + DAYS_AT_ONCE);
    const loaded = await Promise.all(batch.map((date) => findSummaries(date, vehicles)));
    batch.forEach((date, index) => vehicles.forEach((vehicle) => {
      const summary = loaded[index].get(vehicle.id);
      if (summary && (!vehicle_id || vehicle.id === vehicle_id)) found.push({ date, vehicle, day: summary });
    }));
  }
  return found;
}

/** Whether a stop goes over 2 in the morning. */
function isOvernight({ from, until }) {
  if (until - from >= 24 * HOUR_MS) return true;
  const start = hourOf(from) + Number(time(from).slice(3)) / 60;
  const hours = (until - from) / HOUR_MS;
  return start <= NIGHT_HOUR ? start + hours >= NIGHT_HOUR : start + hours >= 24 + NIGHT_HOUR;
}

/** The places where each vehicle stops again and again, the most frequent first. */
function findUsualStops(days, minMinutes) {
  const places = [];
  for (const { date, vehicle, day: report } of days) {
    for (const stop of report.stops) {
      const ms = stop.until - stop.from;
      if (ms < minMinutes * 60_000) continue;
      let place = places.find((p) => p.vehicle.id === vehicle.id && distanceInMeters(p, stop) <= SAME_PLACE_M);
      if (!place) {
        place = { vehicle, latitude: stop.latitude, longitude: stop.longitude, dates: new Set(), stops: [], store: null };
        places.push(place);
      }
      place.dates.add(date);
      place.store ??= stop.unscanned_store || stop.visits[0]?.client_name || null;
      place.stops.push({ date, from: stop.from, until: stop.until, ms, overnight: isOvernight(stop) });
    }
  }
  return places
    .map((p) => ({
      ...p,
      days: p.dates.size,
      total_ms: p.stops.reduce((sum, s) => sum + s.ms, 0),
      overnight: p.stops.some((s) => s.overnight),
      shared: places.some((o) => o.vehicle.id !== p.vehicle.id && o.dates.size > 1 && distanceInMeters(o, p) <= SAME_PLACE_M),
    }))
    .sort((a, b) => b.days - a.days || b.total_ms - a.total_ms);
}

/**
 * Names of a few places, asked one after the other. The answer does not wait longer than `patience`: the search
 * goes on behind, so the names are there the next time.
 */
async function namePlaces(points, patience = 2_500) {
  const names = new Map();
  const search = (async () => {
    for (const point of points) {
      const started = Date.now();
      names.set(point, await findPlace(point).then(placeName, () => null));
      if (Date.now() - started > 20) await new Promise((resolve) => setTimeout(resolve, PLACE_EVERY_MS)); // it was not in memory
    }
  })();
  await Promise.race([search, new Promise((resolve) => setTimeout(resolve, patience).unref())]);
  return (point) => (names.has(point) ? names.get(point) || 'Lieu sans nom' : 'nom pas encore trouvé');
}

module.exports = { findDays, findUsualStops, namePlaces, isOvernight, hourOf };
