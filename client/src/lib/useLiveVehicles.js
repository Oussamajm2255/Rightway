import { useEffect, useState } from 'react';
import { apiGet } from './api';

const RETRY_MS = 5_000;
const LOST_MS = 35_000; // the server answers within 20 s, news or not

/**
 * The vehicles, as they move: the server holds each request until something changes, and the next one follows at once.
 * Stops while the app is in the background. After a failure the last data stays, with the error.
 */
export default function useLiveVehicles() {
  const [state, setState] = useState({});

  useEffect(() => {
    let run = 0;
    let request;

    async function follow() {
      const mine = run;
      let since = '';
      while (mine === run) {
        const current = new AbortController();
        request = current;
        const lost = setTimeout(() => current.abort(), LOST_MS);
        try {
          const data = await apiGet(`/vehicles${since}`, { signal: current.signal });
          if (mine !== run) return;
          since = `?since=${data.tracking.version}`;
          setState({ data });
        } catch (err) {
          if (mine !== run) return;
          const error = err.status ? err.message : 'Pas de connexion. Les données ne sont plus à jour.';
          setState(({ data }) => ({ data, error }));
          since = '';
          await new Promise((resolve) => { setTimeout(resolve, RETRY_MS); });
        } finally {
          clearTimeout(lost);
        }
      }
    }

    const stop = () => {
      run += 1;
      request?.abort();
    };
    const restart = () => {
      stop();
      if (!document.hidden) follow();
    };
    restart();
    document.addEventListener('visibilitychange', restart);
    return () => {
      document.removeEventListener('visibilitychange', restart);
      stop();
    };
  }, []);

  return { ...state, setData: (data) => setState({ data }) };
}
