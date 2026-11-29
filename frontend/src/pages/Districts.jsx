import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Trophy, FlaskConical, TrendingUp, TrendingDown, Minus, Info, ArrowUpDown, ArrowUp, ArrowDown, Database } from 'lucide-react';
import { useApi } from '../lib/hooks.js';
import { hours } from '../lib/format.js';
import { Empty, Skeleton } from '../components/ui.jsx';

import { t } from '../lib/i18n.jsx';
const pct = (x) => (x === null || x === undefined ? '—' : `${Math.round(x * 100)}%`);
// Score components in a fixed order with their own colour (labels always shown alongside, never colour alone).
const PARTS = [
  ['resolution_rate', 'Resolution rate', 'var(--viz-1)'], ['sla_compliance', 'SLA compliance', '#127a3a'], ['overdue_free', 'Not overdue', '#5b49c9'],
  ['speed', 'Speed', '#a36a00'], ['unconfirmed', 'No "still broken"', '#2a9d9d'], ['reopen_free', 'Not reopened', '#c4561f'],
];
const COLUMNS = [
  ['rank', '#'], ['district_name', 'District'], ['score', 'Score'], ['total', 'Total'], ['resolved', 'Resolved'], ['pending', 'Pending'], ['overdue', 'Overdue'],
  ['avg_resolution_hours', 'Avg. time'], ['resolution_rate', 'Resolution rate'], ['sla_compliance', 'SLA compliance'], ['reopened', 'Reopened'], ['critical', 'Critical'], ['trend_pp', 'Trend (SLA)'],
];

function Trend({ pp }) {
  if (pp === null || pp === undefined) return <span className="muted">—</span>;
  const Icon = pp > 0 ? TrendingUp : pp < 0 ? TrendingDown : Minus;
  return <span className="row" style={{ gap: 4, color: pp > 0 ? 'var(--good)' : pp < 0 ? 'var(--critical)' : 'var(--ink-3)' }}><Icon size={14} aria-hidden />{pp > 0 ? '+' : ''}{pp} pp</span>;
}

/** Stacked bar: how many of the 100 points each indicator contributed. */
function Contribution({ c }) {
  return (
    <div className="contrib" role="img" aria-label={PARTS.map(([k, l]) => `${l} ${c[k]} points`).join(', ')}>
      {PARTS.map(([k, l, color]) => <i key={k} title={`${l}: ${c[k]} pts`} style={{ width: `${c[k]}%`, background: color }} />)}
    </div>
  );
}

export default function Districts() {
  const [source, setSource] = useState('live'); // live | demo | official
  const synthetic = source === 'demo';
  const [sort, setSort] = useState({ key: 'rank', dir: 1 });
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null);
  const navigate = useNavigate();
  const { data } = useApi(source === 'official' ? null : `/admin/districts/ranking?source=${source}`);
  const rows = useMemo(() => {
    const list = (data?.districts || []).filter((d) => !q || d.district_name.toLowerCase().includes(q.toLowerCase()));
    const v = (d) => (sort.key === 'rank' ? d.rank ?? Infinity : d[sort.key]);
    return [...list].sort((a, b) => {
      const x = v(a), y = v(b);
      if (x === y) return 0;
      if (x === null || x === undefined) return 1; // missing values always last
      if (y === null || y === undefined) return -1;
      return (typeof x === 'string' ? x.localeCompare(y) : x - y) * sort.dir;
    });
  }, [data, q, sort]);
  const ranked = (data?.districts || []).filter((d) => d.rank);
  const toggle = (key) => setSort((s) => (s.key === key ? { key, dir: -s.dir } : { key, dir: ['rank', 'district_name', 'pending', 'overdue', 'reopened', 'avg_resolution_hours'].includes(key) ? 1 : -1 }));
  const cell = (d, k) => ({
    rank: d.rank ?? <span className="muted" title={`Fewer than ${data.min_complaints} complaints`}>—</span>,
    district_name: <b>{t(d.district_name)}</b>,
    score: d.rank ? <div className="score-cell"><span>{d.score}</span><i style={{ width: `${d.score}%` }} /></div> : <span className="muted small">{t('Insufficient data')}</span>,
    avg_resolution_hours: hours(d.avg_resolution_hours), resolution_rate: pct(d.resolution_rate), sla_compliance: pct(d.sla_compliance),
    trend_pp: <Trend pp={d.trend_pp} />,
  }[k] ?? d[k]);

  return (
    <>
      <div className="page-head">
        <div><h1>{t('District performance')}</h1><p>{t('Scores measure how well complaints are resolved, not how many are received.')}</p></div>
        <span className="spacer" />
        <div className="seg" role="radiogroup" aria-label={t('Data source')}>
          <button type="button" role="radio" aria-checked={source === 'live'} onClick={() => setSource('live')}>{t('JAN SUVIDHA live scores')}</button>
          <button type="button" role="radio" aria-checked={synthetic} onClick={() => setSource('demo')}><FlaskConical size={14} aria-hidden /> {t('Demo scores')}</button>
          <button type="button" role="radio" aria-checked={source === 'official'} onClick={() => setSource('official')}>{t('Official statistics')}</button>
        </div>
      </div>
      {source === 'official' && (
        <div className="card card-pad stack-sm">
          <b>{t('Data unavailable')}</b>
          <p className="small muted">{t('No verified official dataset measures district road-maintenance or grievance-resolution performance in a comparable way, so no official ranking is shown. Road length or population are not used as a substitute.')}</p>
        </div>
      )}
      {source === 'official' ? null : synthetic
        ? <div className="synthetic-banner" role="alert"><FlaskConical size={18} aria-hidden /><div><b>{t('DEMO DATA — SYNTHETIC RECORDS FOR PRODUCT DEMONSTRATION')}</b> {t('Scores from the unified Karnataka demo dataset (the same records as the demo heatmap). Not official government rankings.')}{data?.dataset ? ` · ${data.dataset.records} ${t('synthetic records')} · v${data.dataset.version}` : ''}</div></div>
        : <div className="notice info" style={{ marginBottom: 12 }}><Database aria-hidden /><span><b>{t('Source: live records in this application')}</b>{data ? ` · generated ${new Date(data.generated_at).toLocaleString()}` : ''}. {data?.external_data?.note}</span></div>}
      {!data && source !== 'official' && <Skeleton h={300} />}
      {data && source !== 'official' && (
        <div className="detail-grid">
          <section className="card">
            <div className="card-head"><h3><Trophy size={16} aria-hidden style={{ verticalAlign: -3 }} /> {t('Districts')}</h3><span className="spacer" />
              <input className="input input-sm" style={{ maxWidth: 200 }} placeholder={t('Filter districts')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('Filter districts')} />
              {!synthetic && data.without_district > 0 && <Link className="small" to="/app/complaints?district=none">{data.without_district} {t('without a district')}</Link>}</div>
            {!data.districts.length ? (
              <Empty icon={Info} title={t('No district data yet')}>{t('Complaints need a district to appear here. Use the DEMO DATA preview to see how the scoring works.')}</Empty>
            ) : (
              <>
                {!ranked.length && <div className="card-body small muted">{t('Insufficient data: no district has the {n} complaints needed for a ranking yet; figures are shown without a rank.', { n: data.min_complaints })}</div>}
                <div className="table-wrap">
                  <table className="table">
                    <thead><tr>{COLUMNS.map(([k, l]) => (
                      <th key={k} aria-sort={sort.key === k ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'}>
                        <button type="button" className="th-sort" onClick={() => toggle(k)}>{t(l)}{sort.key === k ? (sort.dir > 0 ? <ArrowUp size={12} aria-hidden /> : <ArrowDown size={12} aria-hidden />) : <ArrowUpDown size={12} aria-hidden className="muted" />}</button>
                      </th>))}</tr></thead>
                    <tbody>
                      {rows.map((d) => [
                        <tr key={d.district_id} style={{ cursor: 'pointer' }} onClick={() => setOpen(open === d.district_id ? null : d.district_id)} aria-expanded={open === d.district_id}>
                          {COLUMNS.map(([k]) => <td key={k}>{cell(d, k)}</td>)}
                        </tr>,
                        open === d.district_id && (
                          <tr key={`${d.district_id}-x`}><td colSpan={COLUMNS.length} style={{ background: 'var(--surface-2)' }}>
                            <div className="stack-sm">
                              <b className="small">{t('Score breakdown')}{d.rank ? '' : ` (${t('Insufficient data')})`}</b>
                              <Contribution c={d.contributions} />
                              <div className="row wrap small" style={{ gap: 12 }}>{PARTS.map(([k, l, color]) => <span key={k} className="row" style={{ gap: 4 }}><i className="dot" style={{ background: color }} />{l}: <b>{d.contributions[k]}</b> / {Math.round(data.weights[k] * 100)}</span>)}</div>
                              <div className="small muted">Overdue rate {pct(d.overdue_rate)} · reopened rate {pct(d.reopened_rate)} · "still broken" rate {pct(d.confirmed_unresolved_rate)} · median time {hours(d.median_resolution_hours)}</div>
                              {!synthetic && <button type="button" className="btn btn-sm" style={{ justifySelf: 'start' }} onClick={() => navigate(`/app/complaints?district=${d.district_id}`)}>{t('Open this district’s complaints')}</button>}
                            </div>
                          </td></tr>
                        ),
                      ])}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
          <aside className="stack" style={{ position: 'sticky', top: 80 }}>
            {ranked.length > 0 && (
              <section className="card card-pad stack-sm">
                <b>{t('Score comparison')}</b>
                {ranked.slice(0, 10).map((d) => (
                  <div key={d.district_id} className="stack-sm" style={{ gap: 2 }}>
                    <div className="row small"><span>{d.rank}. {d.district_name}</span><span className="spacer" /><b>{d.score}</b></div>
                    <Contribution c={d.contributions} />
                  </div>
                ))}
                <div className="row wrap small" style={{ gap: 8 }}>{PARTS.map(([k, l, color]) => <span key={k} className="row" style={{ gap: 4 }}><i className="dot" style={{ background: color }} />{l}</span>)}</div>
              </section>
            )}
            <section className="card card-pad stack-sm">
              <b>{t('How the score works')}</b>
              <ol className="small" style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6 }}>{data.methodology.map((m) => <li key={m}>{m}</li>)}</ol>
            </section>
          </aside>
        </div>
      )}
    </>
  );
}
