import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { apiGet, apiPost } from '../../lib/api';
import { AssistantMark, IconClose } from './icons';
import './FlashMessage.css';

const FIRST_LOOK_MS = 8_000;   // let the page be read first
const LOOK_EVERY_MS = 60_000;
const BUSY_RETRY_MS = 10_000;
const ON_SCREEN_MS = 14_000;
const LEAVING_MS = 250;
const SWIPE_PX = 70;
const LEVEL_NAMES = { URGENT: 'Urgent', WARNING: 'À regarder', INSIGHT: 'Le saviez-vous' };

/** Writing, choosing in a dialog, or looking elsewhere: not the moment. */
function isBusy() {
  return document.hidden
    || Boolean(document.activeElement?.closest('input, textarea, select, [contenteditable="true"]'))
    || Boolean(document.querySelector('.modal-overlay, .prel-modal-overlay, .prel-cat-modal-overlay, .prel-add-backdrop, .session-expiry-overlay, .notif-dropdown, .notif-banner, .sidebar.open'));
}

/**
 * A short message from the assistant, in a corner, while the Super Admin works. The server decides what is worth
 * it and how often; here, it only waits for a good moment, leaves by itself, and never takes the focus.
 */
export default function FlashMessage() {
  const [alert, setAlert] = useState(null);
  const [isLeaving, setIsLeaving] = useState(false);
  const [isHeld, setIsHeld] = useState(false); // under the mouse or the finger: it stays
  const [drag, setDrag] = useState(0);
  const dragFrom = useRef(null);
  const navigate = useNavigate();
  const isOnAssistant = useLocation().pathname.startsWith('/assistant');

  const leave = useCallback(() => {
    setIsLeaving(true);
    setTimeout(() => { setAlert(null); setIsLeaving(false); setDrag(0); }, LEAVING_MS);
  }, []);

  useEffect(() => {
    if (isOnAssistant || alert) return undefined;
    let timer;
    let isActive = true;
    let waiting = null;
    const look = async () => {
      if (!waiting && !document.hidden) waiting = (await apiGet('/assistant/flash').catch(() => ({ alert: null }))).alert;
      if (!isActive) return;
      if (waiting && !isBusy()) {
        apiPost(`/assistant/alerts/${waiting.id}/shown`, {}).catch(() => {});
        setAlert(waiting);
        return;
      }
      timer = setTimeout(look, waiting ? BUSY_RETRY_MS : LOOK_EVERY_MS);
    };
    timer = setTimeout(look, FIRST_LOOK_MS);
    return () => { isActive = false; clearTimeout(timer); };
  }, [isOnAssistant, alert]);

  // An urgent one waits for an answer; the others leave by themselves
  useEffect(() => {
    if (!alert || alert.level === 'URGENT' || isHeld || isLeaving) return undefined;
    const timer = setTimeout(leave, ON_SCREEN_MS);
    return () => clearTimeout(timer);
  }, [alert, isHeld, isLeaving, leave]);

  if (!alert || isOnAssistant) return null;

  const act = (action) => { apiPost(`/assistant/alerts/${alert.id}/${action}`, {}).catch(() => {}); leave(); };
  const talk = () => { act('close'); navigate('/assistant', { state: { ask: alert.question } }); };
  const see = () => { act('close'); navigate(alert.link_url); };

  return (
    <aside
      className={`flash is-${alert.level.toLowerCase()}${isLeaving ? ' is-leaving' : ''}`} role={alert.level === 'URGENT' ? 'alert' : 'status'}
      style={drag ? { transform: `translateX(${drag}px)`, opacity: 1 - Math.abs(drag) / 300, transition: 'none' } : undefined}
      onMouseEnter={() => setIsHeld(true)} onMouseLeave={() => setIsHeld(false)}
      onTouchStart={(e) => { dragFrom.current = e.touches[0].clientX; setIsHeld(true); }}
      onTouchMove={(e) => setDrag(e.touches[0].clientX - dragFrom.current)}
      onTouchEnd={() => { setIsHeld(false); if (Math.abs(drag) > SWIPE_PX) act('close'); else setDrag(0); }}
    >
      <header>
        <AssistantMark size={16} /><span>{LEVEL_NAMES[alert.level]}</span>
        <button type="button" onClick={() => act('close')} aria-label="Fermer"><IconClose /></button>
      </header>
      <strong dir="auto">{alert.title}</strong>
      <p dir="auto">{alert.message}</p>
      <footer>
        <button type="button" className="flash-talk" onClick={talk}>En parler</button>
        {alert.link_url && <button type="button" onClick={see}>Voir</button>}
        <button type="button" className="flash-mute" onClick={() => act('mute')} title="Plus de message sur ce sujet pendant un mois">Ne plus signaler</button>
      </footer>
    </aside>
  );
}
