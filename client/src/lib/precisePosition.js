import { Capacitor } from '@capacitor/core';
import { Geolocation } from '@capacitor/geolocation';

export const IMPRECISE_M = 100;

const GOOD_ENOUGH_M = 25;
const REFINE_MS = 10_000;       // after a first fix, how long to wait for a better one
const REFINE_MORE_MS = 20_000;  // extra time when that first wait only gave an imprecise position
const SLOW_MS = 10_000;         // without any fix: time to advise going outside
const GIVE_UP_MS = 90_000;
const CHECK_MS = 2_000;

// In the APK the plugin can open Android's own "turn on location" window; a web page cannot
const isPhoneApp = Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('Geolocation');

const LOCATION_IS_OFF = 'OS-PLUG-GLOC-0007';
const SETTINGS_CHECK_FAILED = 'OS-PLUG-GLOC-0016'; // e.g. no network at the moment

export const LOCATION_PROBLEMS = {
  off: {
    message: isPhoneApp
      ? 'La localisation (GPS) du téléphone est désactivée. Activez-la avec le bouton ci-dessous ou depuis les raccourcis en haut de l\'écran.'
      : 'Position introuvable. Activez la localisation de l\'appareil, puis réessayez.',
    action: isPhoneApp ? 'Activer la localisation' : 'Réessayer',
  },
  denied: {
    message: isPhoneApp
      ? 'Right Way n\'a pas accès à la position du téléphone. Si le bouton n\'affiche rien : Réglages > Applications > Right Way > Autorisations > Position > Autoriser.'
      : 'La position est bloquée pour ce site. Autorisez-la dans les réglages du navigateur, puis réessayez.',
    action: isPhoneApp ? 'Autoriser la position' : 'Réessayer',
  },
  approximate: {
    message: 'Right Way n\'a accès qu\'à une position approximative. Choisissez « Exacte ». Si le bouton n\'affiche rien : Réglages > Applications > Right Way > Autorisations > Position > Utiliser la position exacte.',
    action: 'Autoriser la position exacte',
  },
  noSignal: {
    message: 'Aucun signal GPS pour le moment. Sortez devant le magasin, puis réessayez.',
    action: 'Réessayer',
  },
};

export class LocationError extends Error {
  constructor(problem) {
    super(LOCATION_PROBLEMS[problem].message);
    this.problem = problem;
    this.action = LOCATION_PROBLEMS[problem].action;
  }
}

/** What keeps the phone from giving its position ('off', 'denied', 'approximate') or null. Asks nothing. */
export async function findLocationProblem() {
  if (!isPhoneApp) return null;
  try {
    const { location, coarseLocation } = await Geolocation.checkPermissions();
    if (location === 'granted') return null;
    return coarseLocation === 'granted' ? 'approximate' : 'denied';
  } catch (err) {
    return err.code === LOCATION_IS_OFF ? 'off' : null;
  }
}

/** If something is missing, open the phone's windows for it (permission, then location on). */
export async function askForLocation() {
  if (!(await findLocationProblem())) return;
  await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 1000, enableLocationFallback: false })
    .catch(() => {}); // only the windows matter here, not this position
}

function watchBrowser(onFix, onError) {
  const id = navigator.geolocation.watchPosition(
    ({ coords }) => onFix(coords),
    (err) => onError(new LocationError({ 1: 'denied', 3: 'noSignal' }[err.code] || 'off')),
    { enableHighAccuracy: true, maximumAge: 0, timeout: GIVE_UP_MS }
  );
  return () => navigator.geolocation.clearWatch(id);
}

const watchPhone = (enableLocationFallback) => (onFix, onError) => {
  const started = Geolocation.watchPosition(
    {
      enableHighAccuracy: true, maximumAge: 0, timeout: GIVE_UP_MS,
      interval: 1000, minimumUpdateInterval: 500, enableLocationFallback,
    },
    (position, err) => (err ? onError(err) : onFix(position.coords))
  );
  started.catch(onError);
  return () => started.then((id) => Geolocation.clearWatch({ id })).catch(() => {});
};

function search(watch, { signal, onSlow }) {
  return new Promise((resolve, reject) => {
    let best = null;
    let searching = false; // false while the phone's own windows are open
    let extended = false;
    let ended = false;
    const timers = [];
    const after = (ms, fn) => timers.push(setTimeout(fn, ms));

    function end(settle, value) {
      if (ended) return;
      ended = true;
      timers.forEach(clearTimeout);
      clearInterval(checking);
      stop();
      settle(value);
    }
    const fail = (err) => { if (!best) end(reject, err); };

    function refineOrFinish() {
      if (extended || best.accuracy <= IMPRECISE_M) {
        end(resolve, best);
        return;
      }
      extended = true;
      onSlow?.();
      after(REFINE_MORE_MS, () => end(resolve, best));
    }

    async function check() {
      const problem = await findLocationProblem();
      if (ended) return;
      if (problem && searching) fail(new LocationError(problem)); // switched off during the search
      if (problem || searching) return;
      searching = true;
      after(SLOW_MS, () => { if (!best) onSlow?.(); });
      after(GIVE_UP_MS, () => fail(new LocationError('noSignal')));
    }

    async function onFix({ latitude, longitude, accuracy }) {
      if (!best && (await findLocationProblem()) === 'approximate') {
        fail(new LocationError('approximate'));
      }
      if (ended) return;
      const isFirst = !best;
      if (isFirst || accuracy < best.accuracy) best = { latitude, longitude, accuracy };
      if (best.accuracy <= (extended ? IMPRECISE_M : GOOD_ENOUGH_M)) end(resolve, best);
      else if (isFirst) after(REFINE_MS, refineOrFinish);
    }

    const checking = setInterval(check, CHECK_MS);
    const stop = watch(onFix, fail);
    check();
    // The page is gone: stop the GPS, nobody is waiting for an answer
    signal?.addEventListener('abort', () => end(() => {}));
  });
}

let useGpsOnly = false; // Google's location service is missing or was refused: don't ask again

/**
 * Current position, as precise as the phone can give within a few seconds.
 * The first GPS fix is often hundreds of metres off, so keep the best one.
 * Asks for the permission and for the location to be turned on when needed.
 * Rejects with a LocationError. `onSlow` is called when the search drags on.
 */
export default async function getPrecisePosition(options = {}) {
  if (!isPhoneApp) {
    if (!navigator.geolocation) throw new LocationError('off');
    return search(watchBrowser, options);
  }

  if (!useGpsOnly) {
    try {
      return await search(watchPhone(false), options);
    } catch (err) {
      const problem = err.problem || await findLocationProblem();
      if (problem) throw new LocationError(problem);
      if (err.code !== SETTINGS_CHECK_FAILED) useGpsOnly = true;
    }
  }
  return search(watchPhone(true), options).catch((err) => {
    throw err.problem ? err : new LocationError('noSignal');
  });
}
