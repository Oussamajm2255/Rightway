export const mapUrl = ({ latitude, longitude }) =>
  `https://www.google.com/maps/search/?api=1&query=${Number(latitude)},${Number(longitude)}`;

export function formatDistance(meters) {
  if (meters < 1000) return `${Math.round(meters / 10) * 10} m`;
  return `${(meters / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} km`;
}
