import { useMemo, useRef, useState } from 'react';
import { STATUS } from '../lib/format.js';

import { t } from '../lib/i18n.jsx';
/** Single-series horizontal bars (magnitude by category/department). */
export function BarList({ rows, label = 'Complaints', color = 'var(--viz-1)' }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  const [tip, setTip] = useState(null);
  if (!rows.length) return <p className="muted small">{t('No data yet.')}</p>;
  return (
    <div className="bars" style={{ position: 'relative' }} onMouseLeave={() => setTip(null)}>
      {rows.map((r, i) => (
        <div className="bar-row" key={r.key} onMouseEnter={(e) => setTip({ i, x: e.currentTarget.offsetLeft + e.currentTarget.offsetWidth / 2, y: e.currentTarget.offsetTop })}>
          <span className="name" title={r.key}>{r.key}</span>
          <span className="track"><span className="fill" style={{ width: `${(r.n / max) * 100}%`, background: color, animationDelay: `${i * 40}ms` }} /></span>
          <span className="num">{r.n}</span>
        </div>
      ))}
      {tip && <div className="tip" style={{ left: tip.x, top: tip.y }}><b>{rows[tip.i].key}</b>{label}: {rows[tip.i].n}</div>}
    </div>
  );
}

const STATUS_COLORS = { submitted: '#8a8c93', under_review: '#2a6fc4', assigned: '#5b49c9', in_progress: '#d39200', resolved: '#1f9d55', rejected: '#c44444' };
/** Status composition as one segmented bar, with a legend (identity never color-only). */
export function StatusStack({ rows }) {
  const total = rows.reduce((s, r) => s + r.n, 0);
  const ordered = Object.keys(STATUS).map((k) => ({ key: k, n: rows.find((r) => r.key === k)?.n || 0 })).filter((r) => r.n);
  if (!total) return <p className="muted small">{t('No complaints yet.')}</p>;
  return (
    <div>
      <div className="stackbar" role="img" aria-label={ordered.map((r) => `${STATUS[r.key]} ${r.n}`).join(', ')}>
        {ordered.map((r, i) => <i key={r.key} title={`${STATUS[r.key]}: ${r.n} (${Math.round((r.n / total) * 100)}%)`} style={{ width: `${(r.n / total) * 100}%`, background: STATUS_COLORS[r.key], animationDelay: `${i * 60}ms` }} />)}
      </div>
      <div className="chart-legend">
        {ordered.map((r) => <span key={r.key}><i style={{ background: STATUS_COLORS[r.key] }} />{STATUS[r.key]} <b>{r.n}</b></span>)}
      </div>
    </div>
  );
}

/** Two series over 30 days: submitted vs resolved. Crosshair + tooltip; legend; data table fallback. */
export function TrendChart({ data }) {
  const ref = useRef(null);
  const [hover, setHover] = useState(null);
  const W = 640, H = 220, P = { l: 28, r: 8, t: 10, b: 24 };
  const max = Math.max(2, ...data.map((d) => Math.max(d.created, d.resolved)));
  const x = (i) => P.l + (i / (data.length - 1)) * (W - P.l - P.r);
  const y = (v) => H - P.b - (v / max) * (H - P.t - P.b);
  const path = (k) => data.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(d[k]).toFixed(1)}`).join('');
  const ticks = useMemo(() => { const s = Math.ceil(max / 4); return [0, s, s * 2, s * 3, s * 4].filter((v) => v <= max + s / 2); }, [max]);
  const onMove = (e) => {
    const r = ref.current.getBoundingClientRect();
    const rel = ((e.clientX - r.left) / r.width) * W;
    setHover(Math.max(0, Math.min(data.length - 1, Math.round(((rel - P.l) / (W - P.l - P.r)) * (data.length - 1)))));
  };
  const fmt = (d) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  const series = [{ k: 'created', label: 'Submitted', c: 'var(--viz-1)' }, { k: 'resolved', label: 'Resolved', c: 'var(--viz-2)' }];
  return (
    <div style={{ position: 'relative' }}>
      <svg ref={ref} className="trend" viewBox={`0 0 ${W} ${H}`} onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img" aria-label={t('Complaints submitted and resolved per day, last 30 days')}>
        {ticks.map((v) => <g key={v}><line className="grid-line" x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} /><text x={P.l - 8} y={y(v) + 4} textAnchor="end">{v}</text></g>)}
        {[0, 7, 14, 21, 29].map((i) => <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? 'start' : i === 29 ? 'end' : 'middle'}>{fmt(data[i].day)}</text>)}
        {series.map((s) => <path key={s.k} className="line" d={path(s.k)} stroke={s.c} style={{ '--len': 2000 }} vectorEffect="non-scaling-stroke" />)}
        {hover !== null && <>
          <line x1={x(hover)} x2={x(hover)} y1={P.t} y2={H - P.b} stroke="var(--ink-3)" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
          {series.map((s) => <circle key={s.k} cx={x(hover)} cy={y(data[hover][s.k])} r="4" fill={s.c} stroke="#fff" strokeWidth="2" vectorEffect="non-scaling-stroke" />)}
        </>}
      </svg>
      {hover !== null && (
        <div className="tip" style={{ left: `${(x(hover) / W) * 100}%`, top: 0 }}>
          <b>{fmt(data[hover].day)}</b>Submitted {data[hover].created} · Resolved {data[hover].resolved}
        </div>
      )}
      <div className="chart-legend">{series.map((s) => <span key={s.k}><i style={{ background: s.c }} />{s.label}</span>)}</div>
      <details className="data-table">
        <summary>{t('View as table')}</summary>
        <table><thead><tr><th>{t('Day')}</th><th>{t('Submitted')}</th><th>{t('Resolved')}</th></tr></thead>
          <tbody>{data.filter((d) => d.created || d.resolved).map((d) => <tr key={d.day}><td>{fmt(d.day)}</td><td>{d.created}</td><td>{d.resolved}</td></tr>)}</tbody></table>
      </details>
    </div>
  );
}
