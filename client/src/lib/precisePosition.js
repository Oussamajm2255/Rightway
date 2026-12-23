const GOOD_ENOUGH_M = 25;
const REFINE_MS = 10_000;       // after a first fix, how long to wait for a better one
const FIRST_FIX_MS = 25_000;

const MESSAGES = {
  1: 'Localisation refusée. Autorisez la localisation pour cette application dans les réglages du téléphone, puis réessayez.',
  2: 'Position introuvable. Activez la localisation (GPS) du téléphone, puis réessayez.',
  3: 'Le GPS met trop de temps à répondre. Placez-vous devant le magasin, puis réessayez.',
};

/**
 * Current position, as precise as the phone can give within a few seconds.
 * The first GPS fix is often hundreds of metres off, so keep the best one.
 */
export default function getPrecisePosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error(MESSAGES[2]));
      return;
    }
    let best = null;
    let timer = null;

    const watchId = navigator.geolocation.watchPosition(
      ({ coords }) => {
        if (!best || coords.accuracy < best.accuracy) {
          best = { latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy };
        }
        if (best.accuracy <= GOOD_ENOUGH_M) finish();
        else if (!timer) timer = setTimeout(finish, REFINE_MS);
      },
      (err) => {
        if (best) return; // the timer returns what we have
        navigator.geolocation.clearWatch(watchId);
        reject(new Error(MESSAGES[err.code] || MESSAGES[2]));
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: FIRST_FIX_MS }
    );

    function finish() {
      clearTimeout(timer);
      navigator.geolocation.clearWatch(watchId);
      resolve(best);
    }
  });
}
