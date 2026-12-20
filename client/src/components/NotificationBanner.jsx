import { useEffect, useState, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import './NotificationBanner.css';

/**
 * In-app heads-up banner for push notifications that arrive while the app is
 * open (Android hides the system tray banner in the foreground). Slides down
 * from the top, auto-dismisses, and is tappable to open the target screen.
 * Several at once are shown one after the other, none is skipped.
 * Driven by the 'rightway:notification' window event (see lib/nativePush.js).
 */
export default function NotificationBanner() {
  const [queue, setQueue] = useState([]); // [{ key, title, body, url }], first one shown
  const [leaving, setLeaving] = useState(false);
  const nextKey = useRef(0);
  const removeTimer = useRef(null);
  const navigate = useNavigate();
  const item = queue[0];

  const dismiss = useCallback(() => {
    setLeaving(true);
    clearTimeout(removeTimer.current);
    removeTimer.current = setTimeout(() => {
      setQueue((prev) => prev.slice(1));
      setLeaving(false);
    }, 260);
  }, []);

  useEffect(() => {
    const onNotif = (e) => {
      const detail = e.detail || {};
      setQueue((prev) => [...prev, {
        key: nextKey.current++,
        title: detail.title || 'Right Way',
        body: detail.body || '',
        url: detail.url || '/',
      }]);
    };
    window.addEventListener('rightway:notification', onNotif);
    return () => {
      window.removeEventListener('rightway:notification', onNotif);
      clearTimeout(removeTimer.current);
    };
  }, []);

  // Each banner gets its own time on screen, shorter when others are waiting
  useEffect(() => {
    if (!item) return;
    const timer = setTimeout(dismiss, queue.length > 1 ? 3000 : 5000);
    return () => clearTimeout(timer);
  }, [item?.key, dismiss]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!item) return null;

  function handleClick() {
    const url = item.url;
    dismiss();
    if (typeof url === 'string' && url.startsWith('/') && url !== '/') {
      navigate(url);
    }
  }

  return (
    <div key={item.key} className={`notif-banner ${leaving ? 'notif-banner-leaving' : ''}`} role="alert">
      <button className="notif-banner-inner" onClick={handleClick}>
        <span className="notif-banner-icon" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9" />
            <path d="M13.73 21a2 2 0 01-3.46 0" />
          </svg>
        </span>
        <span className="notif-banner-text">
          <span className="notif-banner-title">
            {item.title}{queue.length > 1 && ` (+${queue.length - 1})`}
          </span>
          {item.body && <span className="notif-banner-body">{item.body}</span>}
        </span>
      </button>
      <button className="notif-banner-close" onClick={dismiss} aria-label="Fermer">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>
  );
}
