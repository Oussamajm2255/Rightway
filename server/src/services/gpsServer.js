// Reads the GPS provider's platform (GPS-server.net software) the way its own web page does,
// with the account in GPS_USERNAME and GPS_PASSWORD.
// Read-only on purpose: READS lists the only requests this file can send once signed in, and none
// of them changes anything. The platform can also send orders to the cars: never add those here.
const READS = {
  account: ['fn_settings.php', 'load_user_data'],
  vehicles: ['fn_settings.objects.php', 'load_object_data'],
  positions: ['fn_objects.php', 'load_object_data'],
  route: ['fn_history.php', 'load_route_data'],
};

const TIMEOUT_MS = 20_000;

const { GPS_URL, GPS_USERNAME, GPS_PASSWORD } = process.env;
const isConfigured = Boolean(GPS_URL && GPS_USERNAME && GPS_PASSWORD);

/** The platform refused the account: trying again would only get it locked. */
class LoginRefused extends Error {}

let session = null; // { cookies, offsetMs }

async function post(file, fields, cookies = '') {
  const url = new URL(`func/${file}`, GPS_URL);
  if (url.protocol !== 'https:' && process.env.NODE_ENV === 'production') throw new Error('GPS_URL must use https');
  const response = await fetch(url, {
    method: 'POST',
    headers: { Cookie: cookies },
    body: new URLSearchParams(fields),
    redirect: 'manual', // an expired session is sent to the sign-in page
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch((err) => { throw new Error(`GPS platform unreachable (${err.name})`); });
  if (response.status >= 400) throw new Error(`GPS platform answered ${response.status}`);
  return response;
}

async function read(name, cookies, fields) {
  const [file, cmd] = READS[name];
  const text = await (await post(file, { cmd, ...fields }, cookies)).text();
  try {
    return JSON.parse(text);
  } catch {
    return null; // signed out
  }
}

/** The platform writes times in the account's own time zone: "+ 1 hour". */
function parseOffset(timezone) {
  const found = /^([+-]) ?(\d+) hours?(?: (\d+) min\w*)?$/.exec(timezone);
  if (!found) throw new Error(`GPS platform time zone not understood: ${timezone}`);
  const minutes = Number(found[2]) * 60 + Number(found[3] || 0);
  return (found[1] === '-' ? -minutes : minutes) * 60_000;
}

async function signIn() {
  const response = await post('fn_connect.php', {
    cmd: 'login', username: GPS_USERNAME, password: GPS_PASSWORD, remember_me: 'false', mobile: 'false',
  });
  const answer = (await response.text()).trim();
  if (answer.startsWith('ERROR_')) throw new LoginRefused(`GPS platform refused the account: ${answer}`);
  if (answer !== 'LOGIN_TRACKING') throw new Error('GPS platform sign-in answer not understood');

  const cookies = response.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const account = await read('account', cookies);
  if (!account) throw new Error('GPS platform did not keep the session');
  if (account.unit_distance !== 'km') throw new Error('The GPS account must show distances in km');
  return { cookies, offsetMs: parseOffset(account.timezone) };
}

/** Read with the current session, signing in again when it has expired. */
async function query(name, fieldsFor = () => ({})) {
  if (session) {
    const answer = await read(name, session.cookies, fieldsFor());
    if (answer) return answer;
  }
  session = null;
  session = await signIn();
  const answer = await read(name, session.cookies, fieldsFor());
  if (!answer) throw new Error(`GPS platform sent no ${name}`);
  return answer;
}

/** "2026-12-25 19:46:48" -> Date, or null when the tracker never reported. */
function parseTime(value) {
  const time = Date.parse(`${String(value).replace(' ', 'T')}Z`) - session.offsetMs;
  return time > Date.UTC(2000) ? new Date(time) : null;
}

const writeTime = (date) => new Date(date.getTime() + session.offsetMs).toISOString().slice(0, 19).replace('T', ' ');

function parsePosition(time, lat, lng, speed, params) {
  return {
    recorded_at: parseTime(time),
    latitude: Number(lat),
    longitude: Number(lng),
    speed: Math.round(Number(speed)) || 0,
    ignition: params?.acc === undefined ? null : String(params.acc) === '1',
  };
}

const isInTunisia = (p) => p.recorded_at && p.latitude >= 30 && p.latitude <= 38 && p.longitude >= 7 && p.longitude <= 12;

async function fetchVehicles() {
  const vehicles = await query('vehicles');
  return Object.entries(vehicles).map(([tracker_id, v]) => ({ tracker_id, name: v[4] || tracker_id }));
}

/** Last position of every vehicle, and when its tracker last checked in; a parked one stops sending positions. */
async function fetchPositions() {
  const vehicles = await query('positions');
  return Object.entries(vehicles).filter(([, v]) => v.d?.length > 0).map(([tracker_id, v]) => {
    const [server, tracker, lat, lng, , angle, speed, params] = v.d[0];
    const position = parsePosition(tracker, lat, lng, speed, params);
    return {
      ...position,
      tracker_id,
      heading: Math.round(Number(angle)) || 0,
      odometer_km: Math.round(Number(v.o)) || null,
      contact_at: parseTime(server) || position.recorded_at,
    };
  }).filter(isInTunisia);
}

/** Every position one vehicle sent between two moments. */
async function fetchRoute(tracker_id, from, until) {
  const { route } = await query('route', () => ({
    imei: tracker_id, dtf: writeTime(from), dtt: writeTime(until), min_stop_duration: '1',
  }));
  if (!Array.isArray(route)) throw new Error('GPS platform sent no route');
  return route.map(([time, lat, lng, , , speed, params]) => parsePosition(time, lat, lng, speed, params)).filter(isInTunisia);
}

module.exports = { isConfigured, LoginRefused, fetchVehicles, fetchPositions, fetchRoute };
