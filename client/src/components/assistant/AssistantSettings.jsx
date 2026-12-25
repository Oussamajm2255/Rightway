import { useState } from 'react';
import { apiDelete, apiPut } from '../../lib/api';

const LANGUAGES = [['fr', 'Français'], ['ar', 'العربية'], ['en', 'English']];
const ALERTS = [['ALL', 'Tous'], ['IMPORTANT', 'Importants'], ['NONE', 'Aucun']];
const BUDGETS = [5, 10, 20, 50];

const dollars = (value) => `${value.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;

function Choice({ legend, help, options, value, onChange }) {
  return (
    <fieldset className="assistant-setting">
      <legend>{legend}</legend>
      <div className="assistant-choice">
        {options.map(([key, label]) => <button key={key} type="button" aria-pressed={key === value} onClick={() => onChange(key)}>{label}</button>)}
      </div>
      {help && <p>{help}</p>}
    </fieldset>
  );
}

/** Each choice is saved as soon as it is made. */
export default function AssistantSettings({ settings, onChange, onClose }) {
  const [error, setError] = useState('');

  async function save(request) {
    setError('');
    try {
      onChange((await request).settings);
    } catch (err) {
      setError(err.message);
    }
  }
  const put = (change) => save(apiPut('/assistant/settings', change));

  const budgets = BUDGETS.includes(settings.budget_usd) ? BUDGETS : [...BUDGETS, settings.budget_usd].sort((a, b) => a - b);
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card assistant-settings" role="dialog" aria-modal="true" aria-label="Réglages de l'assistant" onClick={(e) => e.stopPropagation()}>
        <h3 className="modal-title">Réglages de l'assistant</h3>
        {error && <div className="error-banner" role="alert">{error}</div>}

        <Choice legend="Langue des réponses et des messages" options={LANGUAGES} value={settings.language} onChange={(language) => put({ language })} />
        <Choice
          legend="Messages pendant que vous travaillez" options={ALERTS} value={settings.alerts} onChange={(alerts) => put({ alerts })}
          help="Quatre par jour au plus, jamais pendant que vous écrivez."
        />
        {settings.muted.length > 0 && (
          <fieldset className="assistant-setting">
            <legend>Sujets que vous ne voulez plus voir</legend>
            <ul className="assistant-muted">
              {settings.muted.map(({ topic, label }) => (
                <li key={topic}>{label}<button type="button" onClick={() => save(apiDelete(`/assistant/mutes/${topic}`))}>Réactiver</button></li>
              ))}
            </ul>
          </fieldset>
        )}
        <Choice legend="Dépense maximale par mois" options={budgets.map((b) => [b, `${b} $`])} value={settings.budget_usd} onChange={(budget_usd) => put({ budget_usd })} />
        <div className="assistant-spent">
          <span>Dépensé ce mois-ci</span><strong>{dollars(settings.spent_usd)}</strong>
          <progress max={settings.budget_usd} value={Math.min(settings.spent_usd, settings.budget_usd)} />
        </div>

        <p className="assistant-privacy">
          L'assistant lit les données de Right Way et ne peut rien modifier. Pour répondre, il envoie à DeepSeek votre question et les données utiles
          (noms, ventes, stock, trajets), jamais les e-mails, téléphones, mots de passe ou photos.
        </p>
        <div className="modal-actions"><button type="button" className="btn btn-primary" onClick={onClose}>Terminé</button></div>
      </div>
    </div>
  );
}
