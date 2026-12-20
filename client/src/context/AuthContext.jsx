import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { apiPost, apiGet, refreshTokens } from '../lib/api';
import { unregisterNativePush } from '../lib/nativePush';
import {
  setTokens,
  getRefreshToken,
  clearTokens,
  isRefreshTokenAvailable,
  getDeviceName,
  getDeviceId,
} from '../lib/tokenManager';

const AuthContext = createContext(null);

const TOKEN_KEY = 'rightway_token';
const USER_KEY = 'rightway_user';
const EXPIRES_AT_KEY = 'rightway_expires_at';
const WARNING_BEFORE = 5 * 60 * 1000; // 5 minutes before expiry

// ── Sync localStorage mirror read for initial render ──
// tokenManager always mirrors writes to localStorage, so this is
// safe for the synchronous useState initializer even in Capacitor.
function readInitialUser() {
  try {
    const stored = localStorage.getItem(USER_KEY);
    return stored ? JSON.parse(stored) : null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(readInitialUser);
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_KEY));
  const [loading, setLoading] = useState(true);
  const [showExpiryModal, setShowExpiryModal] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [logoutSubmitting, setLogoutSubmitting] = useState(false);

  const executeLogout = useCallback(() => {
    // Revoke the server-side refresh token (fire-and-forget).
    // Must happen BEFORE clearTokens() which wipes the token.
    getRefreshToken().then((rt) => {
      if (rt) {
        apiPost('/auth/logout', { refreshToken: rt }).catch(() => {});
      }
    });
    // Detach this device's push token from the user (needs the JWT,
    // which we're about to clear). Fire-and-forget.
    unregisterNativePush();
    // Clear all tokens (Capacitor Preferences + localStorage)
    clearTokens();
    setToken(null);
    setUser(null);
    setShowExpiryModal(false);
    setShowLogoutConfirm(false);
    setLogoutSubmitting(false);
  }, []);

  const requestLogout = useCallback(() => {
    setShowLogoutConfirm(true);
  }, []);

  const cancelLogout = useCallback(() => {
    setShowLogoutConfirm(false);
  }, []);

  const confirmLogout = useCallback(() => {
    setLogoutSubmitting(true);
    // Brief delay to show loading state, then execute
    setTimeout(() => executeLogout(), 150);
  }, [executeLogout]);

  const refreshSession = useCallback(async () => {
    if (await isRefreshTokenAvailable()) {
      const result = await refreshTokens();
      if (result === 'expired') executeLogout();
      if (result !== 'ok') return false;
      setToken(localStorage.getItem(TOKEN_KEY));
      setShowExpiryModal(false);
      return true;
    }

    // Without "Rester connecté": extend the current token (last 5 minutes only)
    try {
      const data = await apiPost('/auth/refresh', {});
      await setTokens(data.token, null);
      setToken(data.token);
      setShowExpiryModal(false);
      return true;
    } catch (err) {
      if (err.status) executeLogout();
      return false;
    }
  }, [executeLogout]);

  const login = useCallback(async (email, password, rememberMe = false) => {
    const data = await apiPost('/auth/login', {
      email,
      password,
      rememberMe,
      deviceName: getDeviceName(),
      deviceId: getDeviceId(),
    });
    await clearTokens(); // drop any session left by a previous user
    await setTokens(data.token, data.refreshToken || null);
    localStorage.setItem(USER_KEY, JSON.stringify(data.user));
    setToken(data.token);
    setUser(data.user);
    return data.user;
  }, []);

  // Reopen a "Rester connecté" session from the login page
  const restoreSession = useCallback(async () => {
    const result = await refreshTokens();
    if (result === 'expired') await clearTokens();
    if (result !== 'ok') return false;
    const data = await apiGet('/auth/me');
    localStorage.setItem(USER_KEY, JSON.stringify(data.user));
    setToken(localStorage.getItem(TOKEN_KEY));
    setUser(data.user);
    return true;
  }, []);

  // ── Handle auth:expired custom event from api.js interceptor ──
  useEffect(() => {
    function handleAuthExpired() {
      executeLogout();
    }
    window.addEventListener('auth:expired', handleAuthExpired);
    return () => window.removeEventListener('auth:expired', handleAuthExpired);
  }, [executeLogout]);

  // ── Initial token verification ──
  useEffect(() => {
    async function verifyToken() {
      if (!token) {
        setLoading(false);
        return;
      }
      try {
        const data = await apiGet('/auth/me');
        const userData = data.user;
        localStorage.setItem(USER_KEY, JSON.stringify(userData));
        setUser(userData);
      } catch (err) {
        // Without network the user stays signed in with their stored profile
        if ([401, 403, 404].includes(err.status)) executeLogout();
      } finally {
        setLoading(false);
      }
    }
    verifyToken();
  }, [token, executeLogout]);

  // Session expiry timer
  useEffect(() => {
    if (!token) return;

    const checkExpiry = async () => {
      const expiresAt = localStorage.getItem(EXPIRES_AT_KEY);
      if (!expiresAt) return;

      const remaining = Number(expiresAt) - Date.now();
      if (remaining > WARNING_BEFORE) return;
      if (await isRefreshTokenAvailable()) {
        refreshSession(); // "Rester connecté": renewed silently
      } else if (remaining <= 0) {
        executeLogout();
      } else {
        setShowExpiryModal(true);
      }
    };

    const interval = setInterval(checkExpiry, 30000); // Check every 30 seconds
    checkExpiry();

    return () => clearInterval(interval);
  }, [token, executeLogout, refreshSession]);

  return (
    <AuthContext.Provider value={{
      user,
      token,
      loading,
      login,
      refreshSession,
      showExpiryModal,
      setShowExpiryModal,
      logout: executeLogout, // direct logout (session expiry, etc.)
      requestLogout,        // shows confirmation first (UI buttons)
      confirmLogout,
      cancelLogout,
      showLogoutConfirm,
      logoutSubmitting,
      restoreSession,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

export default AuthContext;
