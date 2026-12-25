import { useEffect, useState } from 'react';
import { pointAt } from '../lib/vehicles';
import { formatTime } from '../lib/utils';

const WHOLE_DAY_MS = 40_000;
const FRAME_MS = 50;

/** Replay a day's route. `cursor` is a position in `points`, moved here and drawn on the map. */
function RoutePlayback({ points, cursor, onChange }) {
  const [playing, setPlaying] = useState(false);
  const end = points.length - 1;
  const atEnd = cursor >= end;
  const { time, speed } = pointAt(points, Math.min(cursor, end));

  useEffect(() => {
    if (!playing) return undefined;
    const step = Math.max(end / (WHOLE_DAY_MS / FRAME_MS), 0.05);
    const timer = setInterval(() => onChange((c) => Math.min(c + step, end)), FRAME_MS);
    return () => clearInterval(timer);
  }, [playing, end, onChange]);

  useEffect(() => { if (atEnd) setPlaying(false); }, [atEnd]);

  function toggle() {
    if (atEnd) onChange(0);
    setPlaying(!playing);
  }

  return (
    <div className="route-playback">
      <button type="button" className="btn btn-primary btn-sm" onClick={toggle}>{playing ? 'Pause' : 'Rejouer'}</button>
      <input type="range" min={0} max={end} step="any" value={Math.min(cursor, end)} aria-label="Moment de la journée"
        aria-valuetext={`${formatTime(time)}, ${speed} km/h`}
        onChange={(e) => { setPlaying(false); onChange(Number(e.target.value)); }} />
      <span className="route-playback-now"><strong>{formatTime(time)}</strong>{speed} km/h</span>
    </div>
  );
}

export default RoutePlayback;
