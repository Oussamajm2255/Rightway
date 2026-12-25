import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { apiDelete, apiGet, apiPut } from '../lib/api';
import useConversation from '../lib/useConversation';
import AssistantSettings from '../components/assistant/AssistantSettings';
import Composer from '../components/assistant/Composer';
import ConversationList from '../components/assistant/ConversationList';
import Turn from '../components/assistant/Turn';
import { AssistantMark, IconDown, IconNew, IconPanel } from '../components/assistant/icons';
import './AssistantPage.css';

const LIST_KEY = 'rightway_assistant_list';
const NEAR_BOTTOM_PX = 80;
const SEARCH_WAIT_MS = 250;

const IDEAS = [
  { title: 'Le point du jour', question: 'Fais-moi le point : ventes, livraisons en cours et ce qui demande mon attention aujourd\'hui.' },
  { title: 'Vendre plus', question: 'Propose-moi un plan concret pour augmenter les ventes le mois prochain, avec les chiffres qui le justifient.' },
  { title: 'Ce qui cloche', question: 'Qu\'est-ce qui ne va pas en ce moment ? Vérifie le stock, les livraisons, les écarts et les véhicules.' },
  { title: 'L\'équipe', question: 'Compare les commerciaux ce mois-ci : qui progresse, qui baisse, et pourquoi ?' },
  { title: 'Les véhicules', question: 'Quels véhicules s\'arrêtent souvent et longtemps au même endroit ces deux dernières semaines ?' },
  { title: 'Le stock', question: 'Quels produits dois-je commander cette semaine, et quel stock ne se vend plus ?' },
];

const isWide = () => window.matchMedia('(min-width: 1100px)').matches;
const greeting = () => { const hour = new Date().getHours(); return hour >= 18 || hour < 5 ? 'Bonsoir' : 'Bonjour'; };
const LEVEL_NAMES = { URGENT: 'Urgent', WARNING: 'Attention', INSIGHT: 'Idée' };

/** The page takes the space left by the phone's keyboard, so that the question stays in view. */
function useVisibleHeight(ref) {
  useEffect(() => {
    document.body.classList.add('assistant-open'); // hides the phone's bottom menu
    const viewport = window.visualViewport;
    const fit = () => {
      if (viewport.scale !== 1) return; // zoomed in, not a keyboard
      ref.current?.style.setProperty('--visible-height', `${viewport.height}px`);
      if (viewport.height < window.innerHeight) window.scrollTo(0, 0);
    };
    fit();
    viewport.addEventListener('resize', fit);
    return () => { viewport.removeEventListener('resize', fit); document.body.classList.remove('assistant-open'); };
  }, [ref]);
}

/** Keeps the end of the answer in view while it is written, unless the reader went up. */
function useStickToBottom(content, conversationId) {
  const scroller = useRef(null);
  const isStuck = useRef(true);
  const [isAway, setIsAway] = useState(false);

  const toBottom = useCallback((behavior = 'auto') => {
    isStuck.current = true;
    scroller.current.scrollTo({ top: scroller.current.scrollHeight, behavior });
  }, []);

  useEffect(() => {
    const el = scroller.current;
    const measure = () => {
      const away = el.scrollHeight - el.scrollTop - el.clientHeight > NEAR_BOTTOM_PX;
      isStuck.current = !away;
      setIsAway(away);
    };
    const release = (e) => { if (e.deltaY < 0) isStuck.current = false; }; // one notch up is enough to be left alone
    const growth = new ResizeObserver(() => {
      if (isStuck.current) {
        // The question just asked stays at the top of the page while its answer grows under it
        const fresh = content.current.querySelector('.is-fresh');
        const questionTop = fresh ? el.scrollTop + fresh.getBoundingClientRect().top - el.getBoundingClientRect().top - 8 : Infinity;
        el.scrollTop = Math.max(el.scrollTop, Math.min(el.scrollHeight, questionTop));
      }
      measure();
    });
    growth.observe(content.current);
    el.addEventListener('scroll', measure, { passive: true });
    el.addEventListener('wheel', release, { passive: true });
    return () => { growth.disconnect(); el.removeEventListener('scroll', measure); el.removeEventListener('wheel', release); };
  }, [content]);

  useEffect(() => { toBottom(); }, [conversationId, toBottom]);
  return { scroller, isAway, toBottom };
}

export default function AssistantPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();

  const [home, setHome] = useState(null); // { settings, alerts, conversations }
  const [homeError, setHomeError] = useState('');
  const [found, setFound] = useState(null); // conversations matching the search
  const [search, setSearch] = useState('');
  const [isListOpen, setIsListOpen] = useState(() => isWide() && localStorage.getItem(LIST_KEY) !== '0');
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [hasAsked, setHasAsked] = useState(false); // in the conversation on screen

  const page = useRef(null);
  const content = useRef(null);
  const composer = useRef(null);
  useVisibleHeight(page);

  const loadHome = useCallback(() => apiGet('/assistant').then((data) => { setHome(data); setHomeError(''); }).catch((err) => setHomeError(err.message)), []);
  useEffect(() => { loadHome(); }, [loadHome]);

  const updateConversations = useCallback((change) => {
    setHome((h) => (h ? { ...h, conversations: change(h.conversations) } : h));
    setFound((f) => (f ? change(f) : f));
  }, []);

  const conversation = useConversation(id, {
    onStarted: (started, { isShown }) => {
      updateConversations((list) => [{ ...started, updated_at: new Date().toISOString() }, ...list.filter((c) => c.id !== started.id)]);
      if (isShown && started.id !== id) navigate(`/assistant/${started.id}`, { replace: !id });
    },
    onTitle: (conversationId, title) => updateConversations((list) => list.map((c) => (c.id === conversationId ? { ...c, title } : c))),
  });
  const { turns, isWriting } = conversation;
  const isHome = !id && turns.length === 0;
  const { scroller, isAway, toBottom } = useStickToBottom(content, conversation.id);

  const askQuestion = conversation.ask;
  const ask = useCallback(async (text, { deep = localStorage.getItem('rightway_assistant_deep') === '1', isEdit = false } = {}) => {
    setHasAsked(true);
    requestAnimationFrame(() => toBottom('smooth'));
    try {
      await askQuestion(text, { deep, replaceLast: isEdit });
      return true;
    } catch (err) {
      toast.error(err.message);
      return false;
    }
  }, [askQuestion, toBottom, toast]);

  // Sent here with a question, from a flash message
  const sentQuestion = useRef(null);
  useEffect(() => {
    const question = location.state?.ask;
    if (!question || sentQuestion.current === location.key) return;
    sentQuestion.current = location.key;
    navigate('/assistant', { replace: true, state: null });
    ask(question);
  }, [location, navigate, ask]);

  useEffect(() => {
    if (!search.trim()) { setFound(null); return undefined; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      apiGet(`/assistant/conversations?q=${encodeURIComponent(search.trim())}`, { signal: controller.signal })
        .then((data) => setFound(data.conversations)).catch(() => {});
    }, SEARCH_WAIT_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [search]);

  const closeListOnPhone = () => { if (!isWide()) setIsListOpen(false); };
  function toggleList() {
    if (isWide()) localStorage.setItem(LIST_KEY, isListOpen ? '0' : '1');
    setIsListOpen(!isListOpen);
  }
  const startNew = () => { setHasAsked(false); navigate('/assistant'); closeListOnPhone(); composer.current?.focus(); };
  const open = (conversationId) => { setHasAsked(false); navigate(`/assistant/${conversationId}`); closeListOnPhone(); };

  async function rename(conversationId, title) {
    updateConversations((list) => list.map((c) => (c.id === conversationId ? { ...c, title } : c)));
    try {
      await apiPut(`/assistant/conversations/${conversationId}`, { title });
    } catch (err) {
      toast.error(err.message);
      loadHome();
    }
  }

  async function remove(conversationId) {
    try {
      await apiDelete(`/assistant/conversations/${conversationId}`);
      updateConversations((list) => list.filter((c) => c.id !== conversationId));
      if (conversationId === id) navigate('/assistant', { replace: true });
    } catch (err) {
      toast.error(err.message);
    }
  }

  const edit = useCallback((question) => composer.current.edit(question), []);
  const retry = useCallback((question) => ask(question, { isEdit: true }), [ask]);
  const next = useCallback((question) => ask(question), [ask]);

  const settings = home?.settings;
  const title = home?.conversations.find((c) => c.id === conversation.id)?.title || conversation.title;
  const firstName = user?.full_name?.split(' ')[0];

  return (
    <div className={`assistant-page${isListOpen ? ' has-list' : ''}`} ref={page} data-no-pull-refresh>
      {isListOpen && <div className="assistant-list-backdrop" onClick={() => setIsListOpen(false)} />}
      <aside className="assistant-list" aria-hidden={!isListOpen} inert={isListOpen ? undefined : ''}>
        <ConversationList
          conversations={found || home?.conversations || []} currentId={conversation.id} search={search} onSearch={setSearch}
          onNew={startNew} onOpen={open} onRename={rename} onDelete={remove}
          onSettings={() => { closeListOnPhone(); if (settings) setIsSettingsOpen(true); }}
        />
      </aside>

      <section className={`assistant-main${isHome ? ' is-home' : ''}`}>
        <header className="assistant-bar">
          <button type="button" onClick={toggleList} aria-expanded={isListOpen} aria-label="Conversations" title="Conversations"><IconPanel /></button>
          <h1>{!isHome && title}</h1>
          <button type="button" onClick={startNew} aria-label="Nouvelle conversation" title="Nouvelle conversation" disabled={isHome}><IconNew /></button>
        </header>

        <div className="assistant-scroll" ref={scroller}>
          <div className="assistant-thread" ref={content}>
            {conversation.loading && <div className="assistant-loading" aria-label="Chargement"><i /><i /><i /></div>}
            {conversation.error && <div className="turn-error" role="alert"><span>{conversation.error}</span></div>}
            {turns.map((turn, i) => {
              const isLast = i === turns.length - 1;
              return <Turn key={turn.id} turn={turn} isLast={isLast} isFresh={isLast && hasAsked} onEdit={edit} onRetry={retry} onAsk={next} />;
            })}
          </div>
        </div>

        {isHome && (
          <div className="assistant-welcome">
            <AssistantMark size={44} />
            <h2>{greeting()}{firstName && ` ${firstName}`}</h2>
            <p>Ventes, stock, équipe, véhicules : demandez, je cherche dans vos données.</p>
          </div>
        )}

        <div className="assistant-composer">
          {isAway && !isHome && <button type="button" className="assistant-down" onClick={() => toBottom('smooth')} aria-label="Aller à la fin"><IconDown /></button>}
          {settings && !settings.is_configured && (
            <div className="assistant-setup" role="status">L'assistant n'est pas encore relié à DeepSeek : ajoutez la variable DEEPSEEK_API_KEY dans Railway.</div>
          )}
          {homeError && <div className="assistant-setup" role="alert">{homeError} <button type="button" onClick={loadHome}>Réessayer</button></div>}
          <Composer ref={composer} isWriting={isWriting} onSend={ask} onStop={conversation.stop} />
          {!isHome && <p className="assistant-notice">Lecture seule. Vérifiez les chiffres importants.</p>}
        </div>

        {isHome && (
          <div className="assistant-ideas">
            {home?.alerts.length > 0 && (
              <section className="assistant-alerts" aria-label="À surveiller">
                {home.alerts.map((alert) => (
                  <button key={alert.id} type="button" className={`is-${alert.level.toLowerCase()}`} onClick={() => ask(alert.question)}>
                    <span className="alert-level">{LEVEL_NAMES[alert.level]}</span><strong dir="auto">{alert.title}</strong><span dir="auto">{alert.message}</span>
                  </button>
                ))}
              </section>
            )}
            <section className="assistant-cards" aria-label="Idées de questions">
              {IDEAS.map((idea) => (
                <button key={idea.title} type="button" onClick={() => ask(idea.question)}><strong>{idea.title}</strong><span>{idea.question}</span></button>
              ))}
            </section>
          </div>
        )}
      </section>

      {isSettingsOpen && (
        <AssistantSettings settings={settings} onChange={(changed) => setHome((h) => ({ ...h, settings: changed }))} onClose={() => { setIsSettingsOpen(false); loadHome(); }} />
      )}
    </div>
  );
}
