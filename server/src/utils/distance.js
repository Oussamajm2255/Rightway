const EARTH_RADIUS_M = 6370693; // the GPS platform's value: both must give the same distances
const radians = (degrees) => (degrees * Math.PI) / 180;

/** Metres between two GPS points, as the crow flies, with their decimals. */
function exactMeters(a, b) {
  const lat1 = radians(Number(a.latitude));
  const lat2 = radians(Number(b.latitude));
  const dLat = lat2 - lat1;
  const dLng = radians(Number(b.longitude) - Number(a.longitude));
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

const distanceInMeters = (a, b) => Math.round(exactMeters(a, b));

module.exports = { distanceInMeters, exactMeters };
