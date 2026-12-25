const TIME_ZONE = 'Africa/Tunis';

/** "2026-12-25" in Tunisia, `daysAgo` days before `date`. */
function day(date = new Date(), daysAgo = 0) {
  return new Date(date.getTime() - daysAgo * 86_400_000).toLocaleDateString('sv-SE', { timeZone: TIME_ZONE });
}

/** "2026-12-25 14:05" in Tunisia, null for nothing. */
function moment(date) {
  return date ? new Date(date).toLocaleString('sv-SE', { timeZone: TIME_ZONE }).slice(0, 16) : null;
}

const time = (date) => moment(date).slice(11);

function duration(ms) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
  return `${Math.round(minutes / 1440)} jours`;
}

const money = (value) => Number(Number(value || 0).toFixed(3));
const percent = (part, whole) => (Number(whole) > 0 ? Math.round((part / whole) * 1000) / 10 : null);
const dinars = (value) => `${Math.round(value).toLocaleString('fr-FR').replace(/\s/g, ' ')} DT`;

/** "Rue Khaireddine, Bouchoucha (Le Bardo, Tunis)" */
function placeName(place) {
  if (!place) return null;
  const name = [place.street, place.area].filter(Boolean).join(', ');
  return place.region ? `${name || 'Lieu sans nom'} (${place.region})` : name || null;
}

module.exports = { TIME_ZONE, day, moment, time, duration, money, percent, dinars, placeName };
