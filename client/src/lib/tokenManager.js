/**
 * Token Manager — Capacitor Preferences-backed secure storage for
 * access and refresh tokens.  Falls back to localStorage when
 * Capacitor is not available (browser dev) or when the Preferences
 * native plugin hasn't been synced into the APK build yet.
 *
 * Capacitor Preferences uses Android SharedPreferences under the hood,
 * which is app-sandboxed and not exposed to the WebView devtools in
 * release builds — far safer than raw localStorage for credentials.
 *
 * IMPORTANT: The Preferences module is imported DYNAMICALLY because a
 * static `import { Preferences } from '@capacitor/preferences'` throws
 * at module-evaluation time when the native plugin isn't in the APK
 * ("preferences plugin is not implemented on android").
 */

const ACCESS_KEY = 'rightway_access_token';
const REFRESH_KEY = 'rightway_refresh_token';
const USER_KEY = 'rightway_user';
const EXPIRES_AT_KEY = 'rightway_expires_at';

// ── Lazy Preferences loader ──────────────────────────────────────
// The Capacitor Preferences JS bridge throws at import time when the
// native plugin is missing from the APK.  We load it lazily via a
// dynamic import so the error is catchable.

let _preferencesPromise = null;

// The promise itself is cached, so calls made while the plugin is still loading
// wait for it instead of skipping the native store.
function _getPreferences() {
  _preferencesPromise ??= _loadPreferences();
  return _preferencesPromise;
}

async function _loadPreferences() {
  // Only attempt Preferences if we're actually inside Capacitor
  if (!window?.Capacitor?.isNativePlatform?.()) return null;

  try {
    const mod = await import('@capacitor/preferences');
    // Sanity-check: probe the native bridge
    await mod.Preferences.get({ key: '__prefs_probe__' });
    return mod;
  } catch {
    console.warn(
      '[tokenManager] Preferences plugin not in this APK build — using localStorage fallback. Rebuild APK after cap sync.'
    );
    return null;
  }
}

async function _prefSet(key, value) {
  const mod = await _getPreferences();
  if (mod) {
    try { await mod.Preferences.set({ key, value }); } catch { /* noop */ }
  }
}

async function _prefGet(key) {
  const mod = await _getPreferences();
  if (mod) {
    try {
      const { value } = await mod.Preferences.get({ key });
      if (value) return value;
    } catch { /* fall through */ }
  }
  return null;
}

async function _prefRemove(key) {
  const mod = await _getPreferences();
  if (mod) {
    try { await mod.Preferences.remove({ key }); } catch { /* noop */ }
  }
}

// ── Access token ──────────────────────────────────────────────────

export async function setAccessToken(token) {
  // localStorage first: the API reads the token from it synchronously
  localStorage.setItem('rightway_token', token);
  await _prefSet(ACCESS_KEY, token);
}

export async function getAccessToken() {
  const prefVal = await _prefGet(ACCESS_KEY);
  if (prefVal) return prefVal;
  return localStorage.getItem('rightway_token');
}

// ── Refresh token ─────────────────────────────────────────────────

export async function setRefreshToken(token) {
  localStorage.setItem('rightway_refresh_token', token);
  await _prefSet(REFRESH_KEY, token);
}

// localStorage receives every write, so it always holds the current token. The
// native store is the backup for when Android has cleared the WebView's storage.
export async function getRefreshToken() {
  return localStorage.getItem('rightway_refresh_token') || _prefGet(REFRESH_KEY);
}

export async function isRefreshTokenAvailable() {
  const rt = await getRefreshToken();
  return !!rt;
}

// ── Bulk operations ───────────────────────────────────────────────

export async function setTokens(accessToken, refreshToken) {
  localStorage.setItem(EXPIRES_AT_KEY, String(Date.now() + _lifetimeMs(accessToken)));
  await setAccessToken(accessToken);
  if (refreshToken) {
    await setRefreshToken(refreshToken);
  }
}

// Read from the token as a duration, so a phone with a wrong clock is fine
function _lifetimeMs(jwt) {
  try {
    const { exp, iat } = JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return (exp - iat) * 1000;
  } catch {
    return 8 * 60 * 60 * 1000;
  }
}

export async function clearTokens() {
  localStorage.removeItem('rightway_token');
  localStorage.removeItem('rightway_refresh_token');
  localStorage.removeItem(USER_KEY);
  localStorage.removeItem(EXPIRES_AT_KEY);
  await Promise.all([_prefRemove(ACCESS_KEY), _prefRemove(REFRESH_KEY)]);
}

// ── Device info ───────────────────────────────────────────────────

export function getDeviceName() {
  try {
    const ua = navigator.userAgent;
    if (/Android/i.test(ua)) return 'Android';
    if (/iPhone|iPad/i.test(ua)) return 'iOS';
    return 'Web';
  } catch {
    return 'Unknown';
  }
}

export function getDeviceId() {
  try {
    const fp = `${navigator.platform || ''}:${screen.width || 0}x${screen.height || 0}`;
    let hash = 0;
    for (let i = 0; i < fp.length; i++) {
      hash = ((hash << 5) - hash) + fp.charCodeAt(i);
      hash |= 0;
    }
    return `dev_${Math.abs(hash).toString(36)}`;
  } catch {
    return 'dev_unknown';
  }
}
