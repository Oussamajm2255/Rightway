import { useEffect, useRef, useState } from 'react';
import { NavLink } from 'react-router-dom';
import './MobileMenu.css';

const CLOSE_MS = 240; // same as the transition in MobileMenu.css
const DRAG_FROM = 8; // px before a touch is a swipe or a scroll
const SHORT_LIST = 6;

// Related pages together. A short list keeps its own order.
const GROUPS = [
  ['/', '/assistant'],
  ['/livraisons', '/distribution', '/commercials', '/clients', '/vehicules'],
  ['/products', '/stock'],
  ['/benefits', '/statistiques', '/prelevements'],
  ['/users', '/historique', '/parametres'],
];

function groupItems(items) {
  if (items.length <= SHORT_LIST) return [items];
  const known = new Set(GROUPS.flat());
  const groups = GROUPS.map((paths) => paths.map((path) => items.find((item) => item.to === path)).filter(Boolean));
  return [...groups, items.filter((item) => !known.has(item.to))].filter((group) => group.length > 0);
}

/** The menu on a phone: slides over the whole screen, closes with a swipe, a tap outside, Escape or Back. */
export default function MobileMenu({ isOpen, onClose, items, icons, name, initials, roleLabel, onLogout }) {
  const [isShown, setIsShown] = useState(isOpen); // stays true while it slides out
  const [hasMore, setHasMore] = useState(false); // pages below, on a small screen
  const rootRef = useRef(null);
  const panelRef = useRef(null);
  const navRef = useRef(null);
  const backdropRef = useRef(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });

  useEffect(() => {
    if (isOpen) {
      setIsShown(true);
      return undefined;
    }
    const timer = setTimeout(() => setIsShown(false), CLOSE_MS);
    return () => clearTimeout(timer);
  }, [isOpen]);

  // The page behind does not move, and the keyboard stays in the menu
  useEffect(() => {
    if (!isOpen) return undefined;
    const opener = document.activeElement;
    const panel = panelRef.current;
    document.body.classList.add('mobile-menu-open');
    panel.focus({ preventScroll: true });
    panel.querySelector('.mobile-menu-link.active')?.scrollIntoView({ block: 'nearest' });

    const onKeyDown = (e) => {
      if (e.key === 'Escape') onCloseRef.current();
      if (e.key !== 'Tab') return;
      const targets = [...panel.querySelectorAll('a, button')];
      const edge = e.shiftKey ? targets[0] : targets[targets.length - 1];
      if (document.activeElement !== edge && !(e.shiftKey && document.activeElement === panel)) return;
      e.preventDefault();
      (e.shiftKey ? targets[targets.length - 1] : targets[0]).focus();
    };
    // Turned sideways, the fixed sidebar takes over
    const wide = window.matchMedia('(min-width: 769px)');
    const onWide = () => { if (wide.matches) onCloseRef.current(); };
    document.addEventListener('keydown', onKeyDown);
    wide.addEventListener('change', onWide);
    return () => {
      document.body.classList.remove('mobile-menu-open');
      document.removeEventListener('keydown', onKeyDown);
      wide.removeEventListener('change', onWide);
      opener?.focus?.({ preventScroll: true });
    };
  }, [isOpen]);

  const checkMore = () => {
    const nav = navRef.current;
    if (nav) setHasMore(nav.scrollHeight - nav.scrollTop - nav.clientHeight > 8);
  };
  useEffect(() => {
    if (!isOpen) return undefined;
    checkMore();
    window.addEventListener('resize', checkMore);
    return () => window.removeEventListener('resize', checkMore);
  }, [isOpen]);

  // Swipe left to close. The first pixels tell a swipe from a scroll of the list.
  useEffect(() => {
    if (!isOpen) return undefined;
    const root = rootRef.current;
    const panel = panelRef.current;
    const backdrop = backdropRef.current;
    let start = null;
    let offset = 0;
    let isDragging = false;

    const onStart = (e) => {
      const touch = e.touches[0];
      start = e.touches.length === 1 ? { x: touch.clientX, y: touch.clientY, at: e.timeStamp } : null;
      offset = 0;
    };
    const onMove = (e) => {
      if (!start) return;
      const dx = e.touches[0].clientX - start.x;
      const dy = e.touches[0].clientY - start.y;
      if (!isDragging) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < DRAG_FROM) return;
        if (Math.abs(dy) >= Math.abs(dx)) {
          start = null;
          return;
        }
        isDragging = true;
        panel.style.transition = 'none';
        backdrop.style.transition = 'none';
      }
      e.preventDefault();
      offset = Math.max(0, -dx);
      panel.style.transform = `translateX(${-offset}px)`;
      backdrop.style.opacity = String(Math.max(0, 1 - offset / panel.offsetWidth));
    };
    // The styles of the drag are removed at once: it slides on from where the finger left it
    const release = () => {
      for (const element of [panel, backdrop]) element.removeAttribute('style');
      isDragging = false;
      start = null;
    };
    const onEnd = (e) => {
      if (!isDragging) return;
      const speed = offset / Math.max(1, e.timeStamp - start.at);
      const isLeaving = offset > panel.offsetWidth * 0.3 || (offset > 24 && speed > 0.5);
      release();
      if (isLeaving) onCloseRef.current();
    };

    root.addEventListener('touchstart', onStart, { passive: true });
    root.addEventListener('touchmove', onMove, { passive: false });
    root.addEventListener('touchend', onEnd);
    root.addEventListener('touchcancel', release);
    return () => {
      root.removeEventListener('touchstart', onStart);
      root.removeEventListener('touchmove', onMove);
      root.removeEventListener('touchend', onEnd);
      root.removeEventListener('touchcancel', release);
    };
  }, [isOpen]);

  if (!isOpen && !isShown) return null;

  return (
    <div className={`mobile-menu${isOpen ? '' : ' is-closing'}`} ref={rootRef}>
      <div className="mobile-menu-backdrop" ref={backdropRef} onClick={onClose} />
      <div className="mobile-menu-panel" ref={panelRef} role="dialog" aria-modal="true" aria-label="Menu" tabIndex={-1}>
        <div className="mobile-menu-head">
          <div className="mobile-menu-logo">Right Way<span>.</span></div>
          <button type="button" className="mobile-menu-button" onClick={onClose} aria-label="Fermer le menu">
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
              <path d="M5 5l10 10M15 5L5 15" />
            </svg>
          </button>
        </div>

        <nav className={`mobile-menu-nav${hasMore ? ' has-more' : ''}`} aria-label="Pages" ref={navRef} onScroll={checkMore}>
          {groupItems(items).map((group) => (
            <ul key={group[0].to}>
              {group.map((item) => {
                const Icon = icons[item.icon];
                return (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      end={item.to === '/'}
                      className={({ isActive }) => `mobile-menu-link${isActive ? ' active' : ''}`}
                      onClick={onClose}
                    >
                      {Icon && <Icon />}
                      <span>{item.label}</span>
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          ))}
        </nav>

        <div className="mobile-menu-foot">
          <div className="mobile-menu-avatar" aria-hidden="true">{initials}</div>
          <div className="mobile-menu-who">
            <strong>{name}</strong>
            {roleLabel !== name && <span>{roleLabel}</span>}
          </div>
          <button type="button" className="mobile-menu-button" onClick={() => { onClose(); onLogout(); }} aria-label="Déconnexion" title="Déconnexion">
            <icons.logout />
          </button>
        </div>
      </div>
    </div>
  );
}
