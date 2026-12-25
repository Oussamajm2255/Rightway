import { useEffect, useRef, useState } from 'react';

const CATCH_UP_MS = 180; // how far behind the text being received the reader may be

const wantsCalm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The text as if it were typed evenly, although it arrives in bursts. Shown whole once it is finished,
 * and at once to those who asked for less motion.
 */
export default function useSmoothText(text, isWriting) {
  const [length, setLength] = useState(isWriting ? 0 : text.length);
  const target = useRef(text.length);
  target.current = text.length;

  useEffect(() => {
    if (!isWriting || wantsCalm()) return undefined;
    let frame;
    let before = performance.now();
    const step = (now) => {
      const elapsed = Math.min(now - before, 100);
      before = now;
      setLength((shown) => {
        if (shown > target.current) return target.current; // the answer started again
        const left = target.current - shown;
        return left ? shown + Math.max(1, Math.ceil((left * elapsed) / CATCH_UP_MS)) : shown;
      });
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [isWriting]);

  return isWriting && !wantsCalm() ? text.slice(0, length) : text;
}
