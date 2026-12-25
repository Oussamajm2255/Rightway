import { getRefreshToken, setTokens } from './tokenManager';

const API_BASE = import.meta.env.VITE_API_URL || '/api';

// ── Session refresh ───────────────────────────────────────────────
let pendingRefresh = null;

/**
 * Exchange the refresh token for a new session. Concurrent callers share one
 * request. Resolves to:
 *  - 'ok'      new tokens are stored
 *  - 'expired' the user has to sign in again
 *  - 'offline' the server could not answer: the session is kept for later
 */
export function refreshTokens() {
  pendingRefresh ??= requestNewTokens().finally(() => { pendingRefresh = null; });
  return pendingRefresh;
}

async function requestNewTokens() {
  const refreshToken = await getRefreshToken();
  if (!refreshToken) return 'expired';
  try {
    const res = await fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
    if (res.status === 401) return 'expired';
    if (!res.ok) return 'offline';
    const data = await res.json();
    await setTokens(data.token, data.refreshToken);
    return 'ok';
  } catch {
    return 'offline';
  }
}

async function request(endpoint, options = {}) {
  const token = localStorage.getItem('rightway_token');
  const headers = {
    'Content-Type': 'application/json',
    ...options.headers,
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const config = {
    ...options,
    headers,
  };

  if (config.body && typeof config.body === 'object' && !(config.body instanceof FormData)) {
    config.body = JSON.stringify(config.body);
  }

  // Mark this request so the 401 handler can know whether it already
  // attempted a refresh (prevents infinite refresh loops).
  const isRetry = options.__retry === true;

  const response = await fetch(`${API_BASE}${endpoint}`, config);

  // ── Refresh-on-401 interceptor ──────────────────────────────
  if (response.status === 401 && token && !isRetry) {
    const result = await refreshTokens();
    if (result === 'ok') return request(endpoint, { ...options, __retry: true });
    if (result === 'offline') throw new TypeError('Serveur injoignable. Vérifiez votre connexion.');
    window.dispatchEvent(new CustomEvent('auth:expired'));
  }

  return response;
}

/**
 * Retry a request on transient failures with exponential backoff.
 * Only retries GET requests (safe/idempotent) and only on network
 * errors or 5xx server errors (not 4xx client errors).
 */
async function withRetry(fn, maxRetries = 2) {
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fn();
      // Only retry on server errors (5xx) or 429 rate limit
      if ((res.status >= 500 || res.status === 429) && attempt < maxRetries) {
        await new Promise(r => setTimeout(r, Math.pow(2, attempt) * 500));
        continue;
      }
      return res;
    } catch (err) {
      if (err.name === 'AbortError') throw err; // the caller gave up
      // Network error (fetch threw) — retry if attempts remain
      lastError = err;
      if (attempt < maxRetries) {
        await new Promise(r => setTimeout(r, Math.pow(2, attempt) * 500));
      }
    }
  }
  throw lastError;
}

// status tells a refusal by the server from a network failure
function apiError(res, data) {
  return Object.assign(new Error(data.error || `Erreur ${res.status}`), { status: res.status });
}

export async function apiGet(endpoint, options) {
  const res = await withRetry(() => request(endpoint, options));
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw apiError(res, data);
  }
  return res.json();
}

/**
 * Server-sent events of an endpoint: calls onEvent for each one, until the server closes.
 * Read with fetch: EventSource cannot send the sign-in header.
 */
export async function apiStream(endpoint, { signal, onEvent }) {
  const res = await request(endpoint, { signal });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw apiError(res, data);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const events = buffer.split('\n\n');
    buffer = events.pop();
    for (const event of events) {
      if (event.startsWith('data: ')) onEvent(JSON.parse(event.slice(6)));
    }
  }
}

export async function apiGetBlob(endpoint) {
  const res = await withRetry(() => request(endpoint));
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw apiError(res, data);
  }
  return res.blob();
}

export async function apiPost(endpoint, body) {
  const res = await request(endpoint, { method: 'POST', body });
  const data = await res.json();
  if (!res.ok) {
    throw apiError(res, data);
  }
  return data;
}

export async function apiPut(endpoint, body) {
  const res = await request(endpoint, { method: 'PUT', body });
  const data = await res.json();
  if (!res.ok) {
    throw apiError(res, data);
  }
  return data;
}

export async function apiDelete(endpoint) {
  const res = await request(endpoint, { method: 'DELETE' });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw apiError(res, data);
  }
  return res.json().catch(() => ({}));
}

export default { apiGet, apiPost, apiPut, apiDelete };

const API_BASE_RAW = import.meta.env.VITE_API_URL || '/api';

/**
 * Open a PDF in a new tab using a short-lived download token.
 * Replaces JWT-in-query-string pattern to prevent credential leakage.
 */
export async function openPdf(pdfPath, livraisonId) {
  try {
    const tokenRes = await apiGet(`/livraisons/${livraisonId}/pdf-token`);
    window.open(`${API_BASE_RAW}${pdfPath}?dtoken=${encodeURIComponent(tokenRes.token)}`, '_blank');
  } catch (err) {
    // Fallback: open without token (auth middleware will return 401)
    console.error('Failed to fetch PDF download token:', err.message);
    window.open(`${API_BASE_RAW}${pdfPath}`, '_blank');
  }
}

/**
 * Open a report (PDF or Excel) in a new tab.
 * params: URLSearchParams holding the current filters.
 */
export async function openReport(path, params) {
  const { token } = await apiGet('/benefits/report-token');
  params.set('dtoken', token);
  window.open(`${API_BASE_RAW}${path}?${params.toString()}`, '_blank');
}
