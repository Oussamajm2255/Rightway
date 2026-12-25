import { useEffect, useState } from 'react';
import { apiGet } from './api';

/**
 * Load an endpoint, and again every `refreshMs` while the app is in front.
 * After a failed refresh the last data stays, with the error. No endpoint: nothing is loaded.
 */
export default function useLiveData(endpoint, refreshMs) {
  const [state, setState] = useState({});

  useEffect(() => {
    if (!endpoint) return undefined;
    let stale = false;
    async function load() {
      try {
        const data = await apiGet(endpoint);
        if (!stale) setState({ endpoint, data });
      } catch (err) {
        const error = err.status ? err.message : 'Pas de connexion. Les données ne sont plus à jour.';
        if (!stale) setState((s) => ({ endpoint, data: s.endpoint === endpoint ? s.data : undefined, error }));
      }
    }
    load();
    const refresh = () => { if (refreshMs && !document.hidden) load(); };
    const timer = refreshMs && setInterval(refresh, refreshMs);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      stale = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [endpoint, refreshMs]);

  const { data, error } = state.endpoint === endpoint ? state : {};
  return { data, error, setData: (value) => setState({ endpoint, data: value }) };
}
