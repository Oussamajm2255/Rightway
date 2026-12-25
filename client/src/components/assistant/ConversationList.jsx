import { useState } from 'react';
import { IconCheck, IconClose, IconDelete, IconEdit, IconNew, IconSearch, IconSettings } from './icons';

const DAY_MS = 86_400_000;

function groupByDate(conversations) {
  const today = new Date().setHours(0, 0, 0, 0);
  const groups = [
    { label: 'Aujourd\'hui', since: today }, { label: 'Hier', since: today - DAY_MS }, { label: '7 derniers jours', since: today - 7 * DAY_MS },
    { label: '30 derniers jours', since: today - 30 * DAY_MS }, { label: 'Plus ancien', since: -Infinity },
  ].map((group) => ({ ...group, items: [] }));
  conversations.forEach((c) => groups.find((g) => new Date(c.updated_at) >= g.since).items.push(c));
  return groups.filter((g) => g.items.length);
}

function Row({ conversation, isOpen, onOpen, onRename, onDelete }) {
  const [mode, setMode] = useState('view'); // view | rename | delete
  const [title, setTitle] = useState('');

  if (mode === 'rename') {
    const save = () => { if (title.trim()) onRename(conversation.id, title.trim()); setMode('view'); };
    return (
      <li className="conversation is-editing">
        <input
          autoFocus value={title} maxLength={120} aria-label="Nouveau titre" onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setMode('view'); }}
        />
        <button type="button" onClick={save} aria-label="Enregistrer le titre"><IconCheck /></button>
        <button type="button" onClick={() => setMode('view')} aria-label="Annuler"><IconClose /></button>
      </li>
    );
  }
  if (mode === 'delete') {
    return (
      <li className="conversation is-editing">
        <span>Supprimer ?</span>
        <button type="button" className="is-danger" onClick={() => onDelete(conversation.id)}>Oui</button>
        <button type="button" onClick={() => setMode('view')}>Non</button>
      </li>
    );
  }
  return (
    <li className={`conversation${isOpen ? ' is-open' : ''}`}>
      <button type="button" className="conversation-title" aria-current={isOpen || undefined} onClick={() => onOpen(conversation.id)} title={conversation.title}>
        {conversation.title}
      </button>
      <span className="conversation-tools">
        <button type="button" onClick={() => { setTitle(conversation.title); setMode('rename'); }} aria-label={`Renommer ${conversation.title}`}><IconEdit /></button>
        <button type="button" onClick={() => setMode('delete')} aria-label={`Supprimer ${conversation.title}`}><IconDelete /></button>
      </span>
    </li>
  );
}

export default function ConversationList({ conversations, currentId, search, onSearch, onNew, onOpen, onRename, onDelete, onSettings }) {
  return (
    <nav className="conversations" aria-label="Conversations">
      <button type="button" className="conversations-new" onClick={onNew}><IconNew />Nouvelle conversation</button>
      <label className="conversations-search">
        <IconSearch />
        <input type="search" value={search} placeholder="Rechercher" aria-label="Rechercher dans les conversations" maxLength={100} onChange={(e) => onSearch(e.target.value)} />
      </label>
      <div className="conversations-groups">
        {groupByDate(conversations).map((group) => (
          <section key={group.label}>
            <h3>{group.label}</h3>
            <ul>{group.items.map((c) => <Row key={c.id} conversation={c} isOpen={c.id === currentId} onOpen={onOpen} onRename={onRename} onDelete={onDelete} />)}</ul>
          </section>
        ))}
        {conversations.length === 0 && <p className="conversations-empty">{search ? 'Aucun résultat.' : 'Vos conversations apparaîtront ici.'}</p>}
      </div>
      <button type="button" className="conversations-settings" onClick={onSettings}><IconSettings />Réglages de l'assistant</button>
    </nav>
  );
}
