// Names of places, from OpenStreetMap. Only coordinates are sent: nothing says whose they are.
const TIMEOUT_MS = 10_000;
const CACHE_SIZE = 5000;
const ARABIC = /[\u0600-\u06FF]/; // some places have no French name

const cache = new Map(); // cars pass the same streets every day

const withoutPrefix = (name) => name?.replace(/^(Délégation|Gouvernorat)( de| d')? ?/, '');

/** { area, street, region }: "Bouchoucha", "Rue Khaireddine", "Le Bardo, Tunis"; null for what is not known. */
function describe(address = {}) {
  const district = withoutPrefix(address.city_district || address.state_district);
  const names = [address.residential, address.suburb, address.neighbourhood, address.village, address.town, address.county, district]
    .filter(Boolean);
  const area = names.find((name) => !ARABIC.test(name)) || names[0] || null;
  const region = [...new Set([district, withoutPrefix(address.state)])].filter((name) => name && name !== area);
  return { area, street: address.road || null, region: region.join(', ') || null };
}

async function findPlace({ latitude, longitude }) {
  const key = `${latitude.toFixed(3)},${longitude.toFixed(3)}`; // about 100 m
  if (cache.has(key)) return cache.get(key);

  const params = new URLSearchParams({
    format: 'jsonv2', zoom: 17, 'accept-language': 'fr', lat: latitude.toFixed(4), lon: longitude.toFixed(4),
  });
  const response = await fetch(`https://nominatim.openstreetmap.org/reverse?${params}`, {
    headers: { 'User-Agent': 'vehicle-place-lookup/1.0' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`OpenStreetMap answered ${response.status}`);
  const place = describe((await response.json()).address);

  if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value);
  cache.set(key, place);
  return place;
}

module.exports = { findPlace };
