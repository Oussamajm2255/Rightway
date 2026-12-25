import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';

const REST_MS = 120;

/**
 * Panel beside the map on a computer. On a phone, a sheet over the map: scrolling pulls it up, then scrolls what is in it.
 * It rests low, at half height, or over the whole map. onRest(covered): pixels of the map it hides once it stops moving.
 * Ref: showMap() brings it to half height, raise() lifts it there when it is low, or goes back to its top.
 */
const MapSheet = forwardRef(function MapSheet({ header, children, onRest }, ref) {
  const scroller = useRef(null);
  const half = useRef(null);
  const card = useRef(null);
  const [isFull, setIsFull] = useState(false);

  const isSheet = () => half.current.offsetHeight > 0;

  function moveTo(top) {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scroller.current.scrollTo({ top, behavior: still ? 'auto' : 'smooth' });
  }

  function showMap() {
    if (!isSheet()) return;
    onRest(half.current.offsetHeight); // the map can move along with the sheet
    moveTo(half.current.offsetTop);
  }

  function raise() {
    if (!isSheet()) return;
    if (scroller.current.scrollTop < half.current.offsetTop) showMap();
    else if (scroller.current.scrollTop > card.current.offsetTop) moveTo(card.current.offsetTop);
  }

  useImperativeHandle(ref, () => ({ showMap, raise }));

  useLayoutEffect(() => {
    if (!isSheet()) return;
    scroller.current.scrollTop = half.current.offsetTop;
    onRest(half.current.offsetHeight);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = scroller.current;
    let timer;
    const rest = () => {
      const top = card.current.offsetTop - el.scrollTop;
      const covered = el.clientHeight - top;
      setIsFull(isSheet() && top <= 1);
      if (!isSheet()) onRest(0);
      else if (covered < el.clientHeight * 0.6) onRest(covered); // higher, the map is not being looked at
    };
    const wait = () => { clearTimeout(timer); timer = setTimeout(rest, REST_MS); };
    el.addEventListener('scroll', wait, { passive: true });
    window.addEventListener('resize', wait);
    return () => {
      clearTimeout(timer);
      el.removeEventListener('scroll', wait);
      window.removeEventListener('resize', wait);
    };
  }, [onRest]);

  function toggle() {
    const { scrollTop } = scroller.current;
    const atHalf = Math.abs(scrollTop - half.current.offsetTop) < 2;
    if (atHalf) moveTo(0);
    else showMap();
  }

  return (
    <>
      <section className="map-sheet" ref={scroller}>
        <div className="map-sheet-low" />
        <div className="map-sheet-half" ref={half} />
        <div className="map-sheet-card" ref={card}>
          <div className="map-sheet-head">
            <button type="button" className="map-sheet-handle" aria-label="Agrandir ou réduire le panneau" onClick={toggle} />
            {header}
          </div>
          <div className="map-sheet-body">{children}</div>
        </div>
      </section>
      {isFull && <button type="button" className="map-sheet-back" onClick={showMap}>Voir la carte</button>}
    </>
  );
});

export default MapSheet;
