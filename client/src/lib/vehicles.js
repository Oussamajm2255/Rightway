import { metersBetween } from './geo';
import { formatDate, formatTime } from './utils';

const MIN = 60_000;
const SILENT_MOVING_MS = 10 * MIN;
const SILENT_PARKED_MS = 12 * 60 * MIN; // a parked tracker reports rarely, to spare the battery

export const STATES = {
  MOVING: { label: 'En route', className: 'moving' },
  IDLE: { label: 'Arrêté, moteur allumé', className: 'idle' },
  PARKED: { label: 'À l\'arrêt', className: 'parked' },
  SILENT: { label: 'Sans nouvelles', className: 'silent' },
};

export function vehicleState(vehicle, now) {
  if (!vehicle.recorded_at) return 'SILENT';
  const parked = Boolean(vehicle.still_since);
  if (now - new Date(vehicle.contact_at) > (parked ? SILENT_PARKED_MS : SILENT_MOVING_MS)) return 'SILENT';
  if (!parked) return 'MOVING';
  return vehicle.ignition ? 'IDLE' : 'PARKED';
}

/** Its route is copied day by day after a car is added or a long outage: what is newer than route_until is still missing. */
export const isCopying = (vehicle) => new Date(vehicle.recorded_at) - new Date(vehicle.route_until) > 60 * MIN;

/** The GPS platform names a car "Fiorino 222tu4472". */
export function vehicleName({ name }) {
  const found = name.match(/^(.*?)\s*(\d{2,3})\s*tu\s*(\d{1,4})$/i);
  return found
    ? { model: found[1] || 'Véhicule', plate: `${found[2]} TU ${found[3]}` }
    : { model: name, plate: null };
}

/** What to call a car where space is short: its driver's first name, or its plate. */
export function shortName(vehicle) {
  const { model, plate } = vehicleName(vehicle);
  return vehicle.driver_name?.trim().split(/\s+/)[0] || plate || model;
}

export function formatDuration(ms) {
  const minutes = Math.floor(ms / MIN);
  if (minutes < 1) return 'moins d\'1 min';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${String(minutes % 60).padStart(2, '0')}`;
  return `${Math.floor(hours / 24)} j ${hours % 24} h`;
}

export const formatKm = (meters) => `${(meters / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} km`;

/** "14:05", or "24/12/2026 à 14:05" when it was not today. */
export function formatMoment(value, now) {
  const isToday = formatDate(value) === formatDate(now);
  return isToday ? formatTime(value) : `${formatDate(value)} à ${formatTime(value)}`;
}

const DIRECTIONS = ['le nord', 'le nord-est', 'l\'est', 'le sud-est', 'le sud', 'le sud-ouest', 'l\'ouest', 'le nord-ouest'];
const SAME_STREET_M = 300;
const SAME_AREA_M = 3000;

/** Where a car is, in words: { title, street, note }. The place was named a moment ago, so a moving car may have left it. */
export function describePlace(vehicle, state) {
  const { place, store } = vehicle;
  const moved = place ? metersBetween(place, vehicle) : Infinity;
  const onStreet = moved <= SAME_STREET_M;
  const isKnown = place?.area && moved <= SAME_AREA_M;
  const area = isKnown ? place.area : null;

  let title = area && (onStreet ? area : `Secteur ${area}`);
  let note = isKnown ? place.region : null;
  if (store) {
    title = `Chez ${store}`;
    note = area;
  } else if (state === 'MOVING') {
    note = `vers ${DIRECTIONS[Math.round(vehicle.heading / 45) % 8]}`;
  } else if (state === 'SILENT') {
    note = 'Dernière position connue';
  }
  return { title: title || 'Position sur la carte', street: onStreet ? place.street : null, note };
}

const latLng = (p) => [p.latitude, p.longitude];

/** The day's route cut into lines to draw: normal, too fast, or a gap without news. */
export function routeSections({ points, speeding, silences }) {
  const sections = [];
  for (let i = 1; i < points.length; i += 1) {
    const [a, b] = [points[i - 1], points[i]];
    let kind = 'normal';
    if (silences.some((s) => s.from === a.recorded_at)) kind = 'silent';
    else if (speeding.some((s) => a.recorded_at >= s.from && b.recorded_at <= s.until)) kind = 'fast';
    const last = sections[sections.length - 1];
    if (last?.kind === kind) last.line.push(latLng(b));
    else sections.push({ kind, line: [latLng(a), latLng(b)] });
  }
  return sections;
}

const radians = (degrees) => (degrees * Math.PI) / 180;

/** Direction from one point to another, in degrees from north. */
function headingBetween(a, b) {
  const east = (b.longitude - a.longitude) * Math.cos(radians(a.latitude));
  return (Math.atan2(east, b.latitude - a.latitude) * 180) / Math.PI;
}

/** Where the car was at `cursor`, a position between two points (2.5 = halfway from the 3rd to the 4th). */
export function pointAt(points, cursor) {
  const a = points[Math.floor(cursor)];
  const b = points[Math.ceil(cursor)];
  const part = cursor % 1;
  const between = (x, y) => x + (y - x) * part;
  const began = new Date(a.recorded_at).getTime();
  const next = points[Math.min(Math.floor(cursor) + 1, points.length - 1)];
  return {
    latitude: between(a.latitude, b.latitude),
    longitude: between(a.longitude, b.longitude),
    speed: Math.round(between(a.speed, b.speed)),
    heading: headingBetween(a, next),
    time: new Date(between(began, new Date(b.recorded_at).getTime())),
  };
}
