import { useCallback, useEffect, useRef, useState } from 'react';
import { apiGet, apiPost, apiStream } from './api';

const RETRY_MS = 1500;

const wait = (ms, signal) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

/** What the answer becomes with one more event from the server. */
function applyEvent(turn, event) {
  switch (event.type) {
    case 'state':
    case 'done': return event.turn;
    case 'text': return { ...turn, answer: turn.answer + event.text };
    case 'restart': return { ...turn, answer: '' };
    case 'steps': return { ...turn, steps: event.steps };
    case 'thought': return { ...turn, steps: turn.steps.map((s) => (s.id === event.id ? { ...s, text: s.text + event.text } : s)) };
    default: return turn;
  }
}

/**
 * One conversation with the assistant: its turns, and the answer being written, live.
 * The server writes the answer whether or not this page is open, so it is picked up again after a lost
 * connection, a reload or a phone put to sleep.
 */
export default function useConversation(id, { onStarted, onTitle }) {
  const [state, setState] = useState({ id: null, title: null, turns: [], loading: false, error: null });
  const following = useRef(null); // AbortController of the live answer
  const callbacks = useRef({});
  callbacks.current = { onStarted, onTitle };

  const updateLast = useCallback((conversationId, change) => {
    setState((s) => (s.id === conversationId ? { ...s, turns: [...s.turns.slice(0, -1), change(s.turns[s.turns.length - 1])] } : s));
  }, []);

  const follow = useCallback(async (conversationId) => {
    following.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    following.current = controller;
    let finished = false;
    while (!finished && !signal.aborted) {
      try {
        await apiStream(`/assistant/conversations/${conversationId}/live`, {
          signal,
          onEvent: (event) => {
            updateLast(conversationId, (turn) => applyEvent(turn, event));
            if (event.type === 'done') finished = true;
            if (event.title) { // comes on its own, or with the end
              setState((s) => (s.id === conversationId ? { ...s, title: event.title } : s));
              callbacks.current.onTitle?.(conversationId, event.title);
            }
          },
        });
        if (!finished && !signal.aborted) { // it ended while we were away
          const { turns } = await apiGet(`/assistant/conversations/${conversationId}`, { signal });
          setState((s) => (s.id === conversationId ? { ...s, turns } : s));
          finished = turns[turns.length - 1]?.status !== 'RUNNING';
        }
      } catch (err) {
        if (signal.aborted) return;
        if (err.status && err.status < 500) { // refused: trying again would not help
          updateLast(conversationId, (turn) => ({ ...turn, status: 'ERROR', error: err.message }));
          return;
        }
      }
      if (!finished) await wait(RETRY_MS, signal);
    }
  }, [updateLast]);

  // Open the conversation of the address, unless it is the one just started here
  const openId = useRef(null);
  openId.current = state.id;
  const latest = useRef(state);
  latest.current = state;
  useEffect(() => {
    if ((id || null) === openId.current) return undefined;
    following.current?.abort();
    if (!id) {
      setState({ id: null, title: null, turns: [], loading: false, error: null });
      return undefined;
    }
    const controller = new AbortController();
    setState({ id, title: null, turns: [], loading: true, error: null });
    apiGet(`/assistant/conversations/${id}`, { signal: controller.signal })
      .then(({ conversation, turns }) => {
        setState({ id, title: conversation.title, turns, loading: false, error: null });
        if (turns[turns.length - 1]?.status === 'RUNNING') follow(id);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setState((s) => ({ ...s, loading: false, error: err.message }));
      });
    return () => controller.abort();
  }, [id, follow]);

  useEffect(() => () => following.current?.abort(), []);

  /**
   * Asks a question; `replaceLast` takes the place of the last one. It is on screen at once, before the server
   * has it; when the server refuses it, everything is put back and this throws.
   */
  const ask = useCallback(async (text, { deep = false, replaceLast = false } = {}) => {
    const askedFrom = openId.current;
    const { turns } = latest.current;
    const kept = replaceLast ? turns.slice(0, -1) : turns;
    const pending = { id: 'pending', question: text, answer: '', steps: [], status: 'RUNNING', created_at: new Date().toISOString() };
    setState((s) => ({ ...s, error: null, turns: [...kept, pending] }));
    try {
      const { conversation, turn } = await apiPost('/assistant/ask', { text, deep, replace_last: replaceLast, conversation_id: askedFrom });
      callbacks.current.onStarted?.(conversation, { isShown: openId.current === askedFrom });
      if (openId.current !== askedFrom) return; // another conversation was opened meanwhile: the answer waits in this one
      openId.current = conversation.id;
      setState((s) => ({ ...s, id: conversation.id, title: conversation.title, turns: [...kept, turn] }));
      follow(conversation.id);
    } catch (err) {
      if (openId.current === askedFrom) setState((s) => ({ ...s, turns }));
      throw err;
    }
  }, [follow]);

  const stop = useCallback(() => {
    if (openId.current) apiPost(`/assistant/conversations/${openId.current}/stop`, {}).catch(() => {});
  }, []);

  const last = state.turns[state.turns.length - 1];
  return { ...state, isWriting: last?.status === 'RUNNING', ask, stop };
}
