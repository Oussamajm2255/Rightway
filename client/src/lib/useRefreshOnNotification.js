import { useEffect, useRef } from 'react';

/**
 * Call refresh when a notification arrives with the app open, and when the user
 * comes back to it: tapping a notification for the page already on screen does
 * not reload it.
 */
export function useRefreshOnNotification(refresh) {
  const latest = useRef(refresh);
  latest.current = refresh;

  useEffect(() => {
    const run = () => latest.current();
    const onVisible = () => { if (document.visibilityState === 'visible') run(); };
    window.addEventListener('rightway:notification', run);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('rightway:notification', run);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
}
