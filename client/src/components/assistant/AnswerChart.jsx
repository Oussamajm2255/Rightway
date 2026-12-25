import { useEffect, useRef, useState } from 'react';
import { Chart } from 'chart.js/auto';

const COLORS = ['#047857', '#D97706', '#2563EB']; // told apart by colour-blind readers too
const INK = '#556059';
const GRID = '#E3E9E5';
const ROW_PX = 34;

const number = (value) => (value === null ? '—' : value.toLocaleString('fr-FR', { maximumFractionDigits: 2 }));

function options({ type, unit, series, labels }, isLying) {
  const values = { beginAtZero: true, grid: { color: GRID }, border: { display: false }, ticks: { color: INK, maxTicksLimit: 6, callback: (v) => v.toLocaleString('fr-FR', { notation: Math.abs(v) >= 10_000 ? 'compact' : 'standard' }) } };
  const names = { grid: { display: false }, border: { color: GRID }, ticks: { color: INK, autoSkip: !isLying, maxRotation: 0, callback(i) { const name = this.getLabelForValue(i); return name.length > 22 ? `${name.slice(0, 21)}…` : name; } } };
  return {
    indexAxis: isLying ? 'y' : 'x',
    responsive: true,
    maintainAspectRatio: false,
    animation: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? false : { duration: 500 },
    interaction: { mode: 'index', intersect: false, axis: isLying ? 'y' : 'x' },
    scales: isLying ? { x: values, y: names } : { x: names, y: values },
    plugins: {
      legend: { display: series.length > 1, position: 'top', align: 'start', labels: { color: INK, boxWidth: 10, boxHeight: 10, useBorderRadius: true, borderRadius: 3 } },
      tooltip: {
        backgroundColor: '#0E2A21', padding: 10, displayColors: series.length > 1,
        callbacks: { title: ([item]) => labels[item.dataIndex], label: (item) => `${series.length > 1 ? `${item.dataset.label} : ` : ''}${number(item.raw)} ${unit}`.trim() },
      },
    },
    elements: { bar: { borderRadius: 4, borderSkipped: 'start' }, line: { borderWidth: 2, tension: type === 'line' ? 0.25 : 0 }, point: { radius: labels.length > 14 ? 0 : 4, hoverRadius: 6, borderColor: '#fff', borderWidth: 2 } },
  };
}

function ChartTable({ labels, series, unit }) {
  return (
    <div className="answer-table">
      <table>
        <thead><tr><th />{series.map((s) => <th key={s.name} className="is-number">{s.name}{unit && ` (${unit})`}</th>)}</tr></thead>
        <tbody>{labels.map((name, i) => <tr key={i}><td>{name}</td>{series.map((s) => <td key={s.name} className="is-number">{number(s.values[i])}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export default function AnswerChart({ chart }) {
  const canvas = useRef(null);
  const [asTable, setAsTable] = useState(false);
  // Names are read more easily beside lying bars
  const isLying = chart.type === 'bar' && (chart.labels.length > 6 || chart.labels.some((name) => name.length > 10));
  const key = JSON.stringify(chart);

  useEffect(() => {
    if (asTable) return undefined;
    const drawn = new Chart(canvas.current, {
      type: chart.type,
      data: {
        labels: chart.labels,
        datasets: chart.series.map((s, i) => ({
          label: s.name, data: s.values, backgroundColor: COLORS[i], borderColor: COLORS[i], pointBackgroundColor: COLORS[i],
          borderWidth: chart.type === 'line' ? 2 : 0, maxBarThickness: 22, categoryPercentage: 0.75, barPercentage: 0.9,
        })),
      },
      options: options(chart, isLying),
    });
    return () => drawn.destroy();
  }, [key, asTable, isLying]); // eslint-disable-line react-hooks/exhaustive-deps

  const height = isLying ? Math.max(160, chart.labels.length * ROW_PX * Math.max(1, chart.series.length * 0.7) + 50) : 260;
  return (
    <figure className="answer-chart">
      <figcaption>
        <span>{chart.title}{chart.unit && <small> ({chart.unit})</small>}</span>
        <button type="button" onClick={() => setAsTable((v) => !v)}>{asTable ? 'Graphique' : 'Tableau'}</button>
      </figcaption>
      {asTable ? <ChartTable {...chart} /> : (
        <div style={{ height }}><canvas ref={canvas} role="img" aria-label={`${chart.title}. Le bouton Tableau donne les valeurs.`} /></div>
      )}
    </figure>
  );
}
