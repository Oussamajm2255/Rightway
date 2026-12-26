import { Fragment, Suspense, lazy, memo, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { marked } from 'marked';
import { appPath, readChart } from '../../lib/answerParts';

const AnswerChart = lazy(() => import('./AnswerChart')); // Chart.js only when there is something to draw

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
/** Also keeps an amount and its unit on one line: « 2 951 DT » is never cut. */
const plain = (text) => text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity])
  .replace(/(\d) (?=\d{3}(?!\d))/g, '$1\u00a0').replace(/(\d) (?=(?:DT|km|%)(?![\p{L}\d]))/gu, '$1\u00a0');

/** Every element is built here, from known kinds: nothing the model writes becomes HTML, a picture or an outside link. */
function inline(tokens = []) {
  return tokens.map((token, i) => {
    switch (token.type) {
      case 'strong': return <strong key={i}>{inline(token.tokens)}</strong>;
      case 'em': return <em key={i}>{inline(token.tokens)}</em>;
      case 'del': return <del key={i}>{inline(token.tokens)}</del>;
      case 'codespan': return <code key={i}>{plain(token.text)}</code>;
      case 'br': return <br key={i} />;
      case 'link': {
        const path = appPath(token.href);
        return path ? <Link key={i} to={path}>{inline(token.tokens)}</Link> : <Fragment key={i}>{inline(token.tokens)}</Fragment>;
      }
      case 'image': return null;
      default: return <Fragment key={i}>{token.tokens ? inline(token.tokens) : plain(token.text ?? token.raw ?? '')}</Fragment>;
    }
  });
}

const looksNumeric = (text) => /^[\s*~≈+\-−]*[\d\s\u00a0\u202f.,]+\s*(DT|%|km|km\/h|h|j|min|jours?)?[\s*]*$/.test(text) && /\d/.test(text);

function Table({ token }) {
  const isNumeric = token.header.map((_, column) => {
    const cells = token.rows.map((row) => row[column].text).filter((text) => text && text !== '—' && text !== '-');
    return cells.length > 0 && cells.every(looksNumeric);
  });
  return (
    <div className="answer-table" tabIndex={0} role="region" aria-label="Tableau">
      <table>
        <thead><tr>{token.header.map((cell, i) => <th key={i} className={isNumeric[i] ? 'is-number' : undefined}>{inline(cell.tokens)}</th>)}</tr></thead>
        <tbody>
          {token.rows.map((row, r) => (
            <tr key={r}>{row.map((cell, i) => <td key={i} className={isNumeric[i] ? 'is-number' : undefined}>{inline(cell.tokens)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CodeBlock({ token, isWriting }) {
  if (token.lang === 'chart') {
    const chart = readChart(token.text);
    if (chart) return <Suspense fallback={<div className="answer-chart-wait" />}><AnswerChart chart={chart} /></Suspense>;
    return isWriting ? <div className="answer-chart-wait" aria-label="Graphique en préparation" /> : null;
  }
  return <pre><code>{token.text}</code></pre>;
}

/** One block of the answer. Kept as it is while the following ones are being written. */
const Block = memo(({ token, isWriting }) => {
  switch (token.type) {
    case 'heading': {
      const Heading = token.depth <= 2 ? 'h3' : 'h4';
      return <Heading>{inline(token.tokens)}</Heading>;
    }
    case 'paragraph': return <p>{inline(token.tokens)}</p>;
    case 'text': return <>{inline(token.tokens || [token])}</>;
    case 'list': {
      const List = token.ordered ? 'ol' : 'ul';
      return (
        <List start={token.ordered && token.start !== 1 ? token.start : undefined}>
          {token.items.map((item, i) => <li key={i}>{item.tokens.map((t, j) => <Block key={j} token={t} isWriting={isWriting} />)}</li>)}
        </List>
      );
    }
    case 'table': return <Table token={token} />;
    case 'code': return <CodeBlock token={token} isWriting={isWriting} />;
    case 'blockquote': return <blockquote>{token.tokens.map((t, i) => <Block key={i} token={t} isWriting={isWriting} />)}</blockquote>;
    case 'hr': return <hr />;
    case 'space': return null;
    default: return <p>{plain(token.text ?? token.raw ?? '')}</p>;
  }
}, (a, b) => a.token.raw === b.token.raw && a.isWriting === b.isWriting);

export default function Answer({ text, isWriting }) {
  const tokens = useMemo(() => marked.lexer(text, { gfm: true }), [text]);
  const lastIndex = tokens.length - 1;
  return (
    <div className={`answer${isWriting ? ' is-writing' : ''}`} dir="auto">
      {tokens.map((token, i) => <Block key={i} token={token} isWriting={isWriting && i === lastIndex} />)}
    </div>
  );
}
