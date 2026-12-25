import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import haptics from '../../lib/haptics';
import { IconClose, IconDeep, IconSend, IconStop } from './icons';

const MAX_LENGTH = 4000;
const MAX_HEIGHT = 200;
const DEEP_KEY = 'rightway_assistant_deep';

const hasKeyboard = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches;

/** Where questions are written. `onSend(text, { deep, isEdit })` resolves to true once the question is accepted. */
const Composer = forwardRef(({ isWriting, onSend, onStop }, ref) => {
  const [text, setText] = useState('');
  const [isEdit, setIsEdit] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [deep, setDeep] = useState(() => localStorage.getItem(DEEP_KEY) === '1');
  const field = useRef(null);

  useImperativeHandle(ref, () => ({
    focus: () => { if (hasKeyboard()) field.current.focus(); },
    edit: (question) => { setText(question); setIsEdit(true); field.current.focus(); },
  }), []);

  useEffect(() => { if (hasKeyboard()) field.current.focus(); }, []);

  useLayoutEffect(() => {
    const { style } = field.current;
    style.height = 'auto';
    style.height = `${Math.min(field.current.scrollHeight, MAX_HEIGHT)}px`;
  }, [text]);

  const canSend = text.trim().length > 0 && !isWriting && !isSending;

  async function send() {
    if (!canSend) return;
    haptics.tap();
    const question = text.trim();
    setText('');
    setIsEdit(false);
    setIsSending(true);
    const accepted = await onSend(question, { deep, isEdit });
    setIsSending(false);
    if (!accepted) { setText((written) => written || question); setIsEdit(isEdit); } // given back, to try again
  }

  function handleKeyDown(e) {
    if (e.nativeEvent.isComposing) return;
    // On a phone, the Enter key makes a new line: the button sends
    if (e.key === 'Enter' && !e.shiftKey && hasKeyboard()) { e.preventDefault(); send(); }
    if (e.key === 'Escape' && isEdit) { setIsEdit(false); setText(''); }
  }

  function toggleDeep() {
    localStorage.setItem(DEEP_KEY, deep ? '0' : '1');
    setDeep(!deep);
  }

  return (
    <div className="composer">
      {isEdit && (
        <div className="composer-edit">
          Modifier la dernière question
          <button type="button" onClick={() => { setIsEdit(false); setText(''); }} aria-label="Annuler la modification"><IconClose /></button>
        </div>
      )}
      <textarea
        ref={field} rows={1} value={text} maxLength={MAX_LENGTH} dir="auto" enterKeyHint={hasKeyboard() ? 'send' : 'enter'}
        placeholder="Posez une question sur votre activité…" aria-label="Votre question"
        onChange={(e) => setText(e.target.value)} onKeyDown={handleKeyDown}
      />
      <div className="composer-tools">
        <button type="button" className="composer-deep" aria-pressed={deep} onClick={toggleDeep} title="Prend plus de temps pour croiser les données et vérifier">
          <IconDeep />Analyse approfondie
        </button>
        {isWriting
          ? <button type="button" className="composer-send" onClick={onStop} aria-label="Arrêter la réponse" title="Arrêter"><IconStop /></button>
          : <button type="button" className="composer-send" onClick={send} disabled={!canSend} aria-label="Envoyer" title="Envoyer"><IconSend /></button>}
      </div>
    </div>
  );
});

export default Composer;
