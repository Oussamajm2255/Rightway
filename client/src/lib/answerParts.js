// The assistant writes Markdown, with two blocks of our own: ```chart and ```suites

const MAX_LABELS = 31;
const MAX_SERIES = 3;

/** The chart the model described, or null when it cannot be drawn as it is. */
export function readChart(text) {
  let chart;
  try {
    chart = JSON.parse(text);
  } catch {
    return null;
  }
  const { type, title, unit, labels, series } = chart || {};
  const drawable = ['bar', 'line'].includes(type) && Array.isArray(labels) && labels.length >= 1 && labels.length <= MAX_LABELS
    && Array.isArray(series) && series.length >= 1 && series.length <= MAX_SERIES
    && series.every((s) => Array.isArray(s?.values) && s.values.length === labels.length && s.values.every((v) => v === null || Number.isFinite(v)));
  if (!drawable) return null;
  return {
    type,
    title: String(title || ''),
    unit: String(unit || ''),
    labels: labels.map(String),
    series: series.map((s, i) => ({ name: String(s.name || `Série ${i + 1}`), values: s.values })),
  };
}

const NEXT_QUESTIONS = /```suites\s*\n([\s\S]*?)(?:```|$)/;

/** { body, next }: the answer itself, and the questions offered after it. */
export function splitAnswer(answer) {
  const found = NEXT_QUESTIONS.exec(answer);
  if (!found) return { body: answer, next: [] };
  return {
    body: answer.replace(NEXT_QUESTIONS, '').trimEnd(),
    next: found[1].split('\n').map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean).slice(0, 3),
  };
}

/** What to put in the clipboard: the text, without our own blocks. */
export function plainAnswer(answer) {
  return splitAnswer(answer).body.replace(/```chart[\s\S]*?```/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

/** Only pages of the app: an answer never leads outside. */
export function appPath(href) {
  return typeof href === 'string' && /^\/(?![/\\])[\w\-/?=&.%]*$/.test(href) ? href : null;
}
