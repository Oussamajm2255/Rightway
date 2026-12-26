import { useEffect, useId, useRef, useState } from 'react';
import useSmoothText from '../../lib/useSmoothText';
import { IconCheck, IconChevron, IconDeep, IconWarning } from './icons';

const isThought = (step) => step.kind === 'THOUGHT';
const NEAR_THE_END_PX = 24;

const inSeconds = (ms) => {
  const total = Math.max(1, Math.round(ms / 1000));
  return total < 60 ? `${total} s` : `${Math.floor(total / 60)} min ${String(total % 60).padStart(2, '0')}`;
};

/** The model thinks in light Markdown: only the words matter here. */
const plainThought = (text) => text.replace(/\*\*|__|`/g, '').replace(/^#{1,6}\s+/gm, '').replace(/^\s*[-*]\s+/gm, '• ').replace(/\n{3,}/g, '\n\n').trim();

function Thought({ step }) {
  const text = useSmoothText(plainThought(step.text), step.state === 'RUNNING');
  return <p className="thought" dir="auto">{text}</p>;
}

/** Counts the seconds since `from`, while it works. */
function Elapsed({ from }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const ms = now - new Date(from);
  return ms >= 2000 ? <small aria-hidden="true">{inSeconds(ms)}</small> : null;
}

/** Thoughts and readings, in the order they happened. */
function Timeline({ steps }) {
  return (
    <ol className="steps-list">
      {steps.map((s) => (
        <li key={s.id} className={`step is-${s.state.toLowerCase()}`}>
          <span className="step-icon">{isThought(s) ? <IconDeep /> : s.state === 'FAILED' ? <IconWarning /> : s.state === 'DONE' ? <IconCheck /> : <i className="step-dot" />}</span>
          {isThought(s) ? <Thought step={s} /> : <span>{s.label}</span>}
        </li>
      ))}
    </ol>
  );
}

function summary(steps, turn) {
  const thinking = steps.filter(isThought).reduce((total, s) => total + (s.ms || 0), 0);
  const readings = steps.filter((s) => !isThought(s)).length;
  const read = readings && `${readings} lecture${readings > 1 ? 's' : ''} des données`;
  if (thinking) return [`Réflexion de ${inSeconds(thinking)}`, read].filter(Boolean).join(' · ');
  return [read, turn.finished_at && inSeconds(new Date(turn.finished_at) - new Date(turn.created_at))].filter(Boolean).join(' · ');
}

/**
 * What happens before the answer. While it works, the thoughts are written live in a small window that follows
 * them; once the answer starts, everything folds into one line that can be opened again.
 */
export default function Steps({ turn, hasAnswer }) {
  const { steps, status } = turn;
  const isWorking = status === 'RUNNING' && !hasAnswer;
  const hasThoughts = steps.some(isThought);
  const [choice, setChoice] = useState(null); // what the reader asked for: true open, false closed
  const isOpen = choice ?? (isWorking && hasThoughts);
  const contentId = useId();

  // Follow the thought being written, unless the reader scrolled up to read
  const windowRef = useRef(null);
  const follows = useRef(true);
  const letGo = () => { follows.current = false; }; // until they come back to the end
  const isLive = isWorking && hasThoughts && choice === null;
  useEffect(() => {
    if (!isLive || !isOpen) return undefined;
    const box = windowRef.current;
    const observer = new ResizeObserver(() => { if (follows.current) box.scrollTop = box.scrollHeight; });
    observer.observe(box.firstElementChild);
    return () => observer.disconnect();
  }, [isLive, isOpen]);

  if (!isWorking && !steps.length) return null;

  const reading = steps.filter((s) => !isThought(s) && s.state === 'RUNNING').at(-1);
  const label = reading ? reading.label : steps.at(-1)?.kind !== 'THOUGHT' && steps.length ? 'Analyse des résultats' : 'Réflexion';
  const heading = isWorking
    ? <><span className="shimmer" role="status">{label}…</span><Elapsed from={turn.created_at} /></>
    : summary(steps, turn);

  return (
    <div className="turn-steps">
      {steps.length ? (
        <button type="button" aria-expanded={isOpen} aria-controls={contentId} onClick={() => setChoice(!isOpen)}><IconChevron />{heading}</button>
      ) : <div className="turn-working">{heading}</div>}
      <div id={contentId} className={`steps-fold${isOpen ? ' is-open' : ''}`} inert={isOpen ? undefined : ''}>
        <div
          ref={windowRef}
          className={`steps-window${isLive ? ' is-live' : ''}`}
          onWheel={letGo}
          onTouchMove={letGo}
          onScroll={({ currentTarget: box }) => { if (box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_THE_END_PX) follows.current = true; }}
        >
          <Timeline steps={steps} />
        </div>
      </div>
    </div>
  );
}
