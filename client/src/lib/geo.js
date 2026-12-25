export const mapUrl = ({ latitude, longitude }) =>
  `https://www.google.com/maps/search/?api=1&query=${Number(latitude)},${Number(longitude)}`;

/** Straight-line metres, close enough over a few kilometres. */
export function metersBetween(a, b) {
  const north = (b.latitude - a.latitude) * 111_320;
  const east = (b.longitude - a.longitude) * 111_320 * Math.cos((a.latitude * Math.PI) / 180);
  return Math.hypot(north, east);
}

export function formatDistance(meters) {
  if (meters < 1000) return `${Math.round(meters / 10) * 10} m`;
  return `${(meters / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} km`;
}
