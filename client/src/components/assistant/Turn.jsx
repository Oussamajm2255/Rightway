import { memo, useState } from 'react';
import useSmoothText from '../../lib/useSmoothText';
import { plainAnswer, splitAnswer } from '../../lib/answerParts';
import Answer from './Answer';
import Steps from './Steps';
import { AssistantMark, IconCheck, IconCopy, IconEdit, IconRetry, IconWarning } from './icons';

function CopyButton({ text, label }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch { /* the browser refused: nothing was copied, the icon says so */ }
  }
  return (
    <button type="button" className="turn-action" onClick={copy} aria-label={copied ? 'Copié' : label} title={copied ? 'Copié' : label}>
      {copied ? <IconCheck /> : <IconCopy />}
    </button>
  );
}

/** A question and its answer. `isFresh`: asked just now, so it gets the whole height of the page. */
const Turn = memo(({ turn, isLast, isFresh, onEdit, onRetry, onAsk }) => {
  const isWriting = turn.status === 'RUNNING';
  const { body, next } = splitAnswer(turn.answer);
  const shown = useSmoothText(body, isWriting);
  const hasAnswer = body.length > 0;

  return (
    <article className={`turn${isFresh ? ' is-fresh' : ''}`}>
      <div className="turn-question">
        <p dir="auto">{turn.question}</p>
        <div className="turn-actions">
          <CopyButton text={turn.question} label="Copier la question" />
          {isLast && !isWriting && <button type="button" className="turn-action" onClick={() => onEdit(turn.question)} aria-label="Modifier la question" title="Modifier"><IconEdit /></button>}
        </div>
      </div>

      <div className="turn-answer">
        <span className={`turn-mark${isWriting ? ' is-writing' : ''}`}><AssistantMark /></span>
        <div className="turn-content">
          <Steps turn={turn} hasAnswer={hasAnswer} />
          {hasAnswer && <Answer text={shown} isWriting={isWriting} />}
          {turn.status === 'STOPPED' && <p className="turn-note">Réponse arrêtée.</p>}
          {turn.status === 'ERROR' && (
            <div className="turn-error" role="alert"><IconWarning /><span>{turn.error}</span></div>
          )}
          {!isWriting && (
            <div className="turn-actions">
              {hasAnswer && <CopyButton text={plainAnswer(turn.answer)} label="Copier la réponse" />}
              {isLast && <button type="button" className="turn-action" onClick={() => onRetry(turn.question)} aria-label="Refaire la réponse" title="Refaire la réponse"><IconRetry /></button>}
            </div>
          )}
          {isLast && !isWriting && next.length > 0 && (
            <div className="turn-next">
              {next.map((question) => <button key={question} type="button" dir="auto" onClick={() => onAsk(question)}>{question}</button>)}
            </div>
          )}
        </div>
      </div>
    </article>
  );
});

export default Turn;
