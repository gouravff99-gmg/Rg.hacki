import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Trophy, FlaskConical, TrendingUp, TrendingDown, Minus, Info, ArrowUpDown, ArrowUp, ArrowDown, Database, Globe, Building2, Eye } from 'lucide-react';
import { useApi } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { hours } from '../lib/format.js';
import { Empty, Skeleton, useToast } from '../components/ui.jsx';
import { bandStyle } from '../lib/performance.js';
import { t } from '../lib/i18n.jsx';

const pct = (x) => (x === null || x === undefined ? '—' : `${Math.round(x * 100)}%`);
// Score components (same order and weights as the public leaderboard). Labels are always shown next to colours.
const PARTS = [
  ['sla_compliance', 'SLA compliance', '#127a3a'], ['resolution_rate', 'Resolution rate', 'var(--viz-1)'], ['speed', 'Resolution speed', '#a36a00'],
  ['pending_performance', 'Pending complaints', '#5b49c9'], ['reopen_free', 'Not reopened', '#c4561f'],
];
const COLUMNS = [
  ['rank', '#'], ['district_name', 'District'], ['state', 'State'], ['score', 'Score'], ['total', 'Total'], ['resolved', 'Resolved'], ['pending', 'Pending'], ['overdue', 'Overdue'],
  ['avg_resolution_hours', 'Avg. time'], ['resolution_rate', 'Resolution rate'], ['sla_compliance', 'SLA compliance'], ['reopened', 'Reopened'], ['critical', 'Critical'], ['trend_pp', 'Trend (SLA)'],
];

function Trend({ pp }) {
  if (pp === null || pp === undefined) return <span className="muted">—</span>;
  const Icon = pp > 0 ? TrendingUp : pp < 0 ? TrendingDown : Minus;
  return <span className="row" style={{ gap: 4, color: pp > 0 ? 'var(--good)' : pp < 0 ? 'var(--critical)' : 'var(--ink-3)' }}><Icon size={14} aria-hidden />{pp > 0 ? '+' : ''}{pp} pp</span>;
}

/** Stacked bar: how many of the 100 points each component contributed. */
function Contribution({ c }) {
  return (
    <div className="contrib" role="img" aria-label={PARTS.map(([k, l]) => `${l} ${c[k]} points`).join(', ')}>
      {PARTS.map(([k, l, color]) => <i key={k} title={`${l}: ${c[k]} pts`} style={{ width: `${c[k]}%`, background: color }} />)}
    </div>
  );
}

/** Six-month score history (bars; months without enough complaints are shown as gaps). */
function History({ source, district, bands }) {
  const { data } = useApi(`/admin/districts/history?source=${source}&district=${encodeURIComponent(district)}`);
  if (!data) return <Skeleton h={60} />;
  return (
    <div className="hist" role="img" aria-label={data.history.map((h) => `${h.month}: ${h.score ?? 'insufficient data'}`).join(', ')}>
      {data.history.map((h) => (
        <div key={h.month} className="hist-col" title={`${h.month}: ${h.score ?? t('Insufficient data')} (${h.complaints})`}>
          <span className="small">{h.score ?? '—'}</span>
          <i style={{ height: `${h.score ?? 0}%`, background: h.score === null ? 'var(--line)' : bandStyle((bands.find((b) => h.score >= b.min) || {}).key).color }} />
          <span className="small muted">{h.month.slice(5)}</span>
        </div>
      ))}
    </div>
  );
}

export default function Districts() {
  const [source, setSource] = useState('live'); // live | demo | official
  const synthetic = source === 'demo';
  const [sort, setSort] = useState({ key: 'rank', dir: 1 });
  const [q, setQ] = useState('');
  const [state, setState] = useState('');
  const [category, setCategory] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [open, setOpen] = useState(null);
  const navigate = useNavigate();
  const toast = useToast();
  const qs = new URLSearchParams({ source, ...(!synthetic && category && { category }), ...(!synthetic && from && { from }), ...(!synthetic && to && { to }) }).toString();
  const { data, reload } = useApi(source === 'official' ? null : `/admin/districts/ranking?${qs}`);
  const rows = useMemo(() => {
    const list = (data?.districts || []).filter((d) => (!state || d.state === state) && (!q || d.district_name.toLowerCase().includes(q.toLowerCase())));
    const v = (d) => (sort.key === 'rank' ? d.rank ?? Infinity : d[sort.key]);
    return [...list].sort((a, b) => {
      const x = v(a), y = v(b);
      if (x === y) return 0;
      if (x === null || x === undefined) return 1; // missing values always last
      if (y === null || y === undefined) return -1;
      return (typeof x === 'string' ? x.localeCompare(y) : x - y) * sort.dir;
    });
  }, [data, q, sort, state]);
  const ranked = rows.filter((d) => d.rank);
  const toggle = (key) => setSort((s) => (s.key === key ? { key, dir: -s.dir } : { key, dir: ['rank', 'district_name', 'state', 'pending', 'overdue', 'reopened', 'avg_resolution_hours'].includes(key) ? 1 : -1 }));
  const cell = (d, k) => ({
    rank: d.rank ?? <span className="muted" title={`Fewer than ${data.min_complaints} complaints`}>—</span>,
    district_name: <b>{t(d.district_name)}</b>, state: t(d.state || '—'),
    score: d.rank ? <div className="score-cell"><span>{d.score}</span><i style={{ width: `${d.score}%`, background: bandStyle(d.band).color }} /></div> : <span className="muted small">{t('Insufficient data')}</span>,
    avg_resolution_hours: hours(d.avg_resolution_hours), resolution_rate: pct(d.resolution_rate), sla_compliance: pct(d.sla_compliance),
    trend_pp: <Trend pp={d.trend_pp} />,
  }[k] ?? d[k]);
  const regenerate = async () => {
    if (!window.confirm(t('Generate a new simulated dataset? Every demo score and rank will change (real complaints are not affected).'))) return;
    try { await api.post('/admin/districts/demo/regenerate'); toast.success(t('New demo dataset generated')); reload(true); } catch (x) { toast.error(t('Action failed'), x.message); }
  };
  const setPublic = async (s) => {
    try { await api.post('/admin/districts/public-source', { source: s }); toast.success(t('Public rankings updated')); reload(true); }
    catch (x) { toast.error(t('Could not change the public source'), x.message); }
  };

  return (
    <>
      <div className="page-head">
        <div><h1>{t('District analytics')}</h1><p>{t('Scores measure how well complaints are resolved, not how many are received. The public leaderboard uses the same formula.')}</p></div>
        <span className="spacer" />
        <Link className="btn" to="/app/rankings"><Eye aria-hidden />{t('View public leaderboard')}</Link>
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
        ? <div className="synthetic-banner" role="alert"><FlaskConical size={18} aria-hidden /><div><b>{t('DEMO DATA — SIMULATED RESULTS — NOT OFFICIAL GOVERNMENT STATISTICS')}</b> {t('All 31 districts have simulated figures generated from a fixed seed, scored with the same formula as live data.')}</div></div>
        : <div className="notice info" style={{ marginBottom: 12 }}><Database aria-hidden /><span><b>{t('Source: live records in this application')}</b>{data ? ` · generated ${new Date(data.generated_at).toLocaleString()}` : ''}. {data?.external_data?.note}</span></div>}
      {data && source !== 'official' && (
        <div className="card card-pad row wrap" style={{ gap: 12, marginBottom: 12 }}>
          <Globe size={18} aria-hidden />
          <div className="stack-sm" style={{ gap: 2, flex: 1, minWidth: 240 }}>
            <b>{t('Public leaderboard shows')}: {data.public_source === 'live' ? t('Live records') : t('Demo data')}</b>
            <span className="small muted">{data.live_verified ? t('Verified live records exist, so the public leaderboard can switch to live data.') : t('Live mode stays locked until at least one district has enough complaints with a resolved outcome.')}</span>
          </div>
          <div className="seg" role="radiogroup" aria-label={t('Public leaderboard source')}>
            <button type="button" role="radio" aria-checked={data.public_source === 'demo'} onClick={() => setPublic('demo')}>{t('Demo data')}</button>
            <button type="button" role="radio" aria-checked={data.public_source === 'live'} disabled={!data.live_verified} onClick={() => setPublic('live')}>{t('Live records')}</button>
          </div>
          {synthetic && <button type="button" className="btn btn-sm" onClick={regenerate}>{t('Regenerate demo dataset')}</button>}
        </div>
      )}
      {data && source !== 'official' && (
        <div className="card card-pad row wrap" style={{ gap: 8, marginBottom: 12 }}>
          <select className="select select-sm" style={{ maxWidth: 200 }} value={state} onChange={(e) => setState(e.target.value)} aria-label={t('State')}>
            <option value="">{t('All states')}</option>{data.states.map((s) => <option key={s.state} value={s.state}>{t(s.state)}</option>)}
          </select>
          <select className="select select-sm" style={{ maxWidth: 220 }} value={category} disabled={synthetic} onChange={(e) => setCategory(e.target.value)} aria-label={t('Category')}>
            <option value="">{t('All categories')}</option>{data.categories.map((c) => <option key={c} value={c}>{t(c)}</option>)}
          </select>
          <label className="row small" style={{ gap: 6 }}>{t('From')}<input type="date" className="input input-sm" disabled={synthetic} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="row small" style={{ gap: 6 }}>{t('To')}<input type="date" className="input input-sm" disabled={synthetic} value={to} onChange={(e) => setTo(e.target.value)} /></label>
          {(state || category || from || to) && <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setState(''); setCategory(''); setFrom(''); setTo(''); }}>{t('Clear filters')}</button>}
          <span className="spacer" /><span className="small muted">{t('Reporting period')}: {data.period.from} – {data.period.to}</span>
          {synthetic && <span className="small muted" style={{ flexBasis: '100%' }}>{t('Demo figures are district-level totals, so the category and date filters apply to live records only.')}</span>}
        </div>
      )}
      {!data && source !== 'official' && <Skeleton h={300} />}
      {data && source !== 'official' && (
        <div className="detail-grid">
          <div className="stack">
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
                                <div className="row wrap small" style={{ gap: 12 }}>{PARTS.map(([k, l, color]) => <span key={k} className="row" style={{ gap: 4 }}><i className="dot" style={{ background: color }} />{t(l)}: <b>{d.contributions[k]}</b> / {Math.round(data.weights[k] * 100)}</span>)}</div>
                                <div className="small muted">{t('Overdue rate')} {pct(d.overdue_rate)} · {t('reopened rate')} {pct(d.reopened_rate)} · {t('median time')} {hours(d.median_resolution_hours)}</div>
                                <b className="small">{t('Performance history (score by month received)')}</b>
                                <History source={synthetic ? 'demo' : 'live'} district={d.district_name} bands={data.bands} />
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
            <section className="card">
              <div className="card-head"><h3><Building2 size={16} aria-hidden style={{ verticalAlign: -3 }} /> {t('Department-wise performance')}</h3></div>
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>#</th><th>{t('Department')}</th><th>{t('Score')}</th><th>{t('Total')}</th><th>{t('Resolved')}</th><th>{t('Pending')}</th><th>{t('SLA compliance')}</th><th>{t('Median time')}</th></tr></thead>
                  <tbody>{data.departments.map((x) => (
                    <tr key={x.department}><td>{x.rank ?? '—'}</td><td><b>{t(x.department)}</b></td><td>{x.eligible ? x.score : <span className="muted small">{t('Insufficient data')}</span>}</td><td>{x.total}</td><td>{x.resolved}</td><td>{x.pending}</td><td>{pct(x.sla_compliance)}</td><td>{hours(x.median_resolution_hours)}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            </section>
          </div>
          <aside className="stack" style={{ position: 'sticky', top: 80 }}>
            <section className="card card-pad stack-sm">
              <b>{t('State-wise comparison')}</b>
              {data.states.map((s) => (
                <div key={s.state} className="stack-sm" style={{ gap: 2 }}>
                  <div className="row small"><span>{t(s.state)} <span className="muted">· {s.ranked}/{s.districts} {t('ranked')}</span></span><span className="spacer" /><b>{s.average_score ?? '—'}</b></div>
                  <span className="perf-bar"><i style={{ width: `${s.average_score ?? 0}%`, background: 'var(--night-3)' }} /></span>
                  <span className="small muted">{t('Resolution rate')} {pct(s.resolution_rate)} · {t('SLA')} {pct(s.average_sla)} · {s.pending} {t('pending')}</span>
                </div>
              ))}
            </section>
            {ranked.length > 0 && (
              <section className="card card-pad stack-sm">
                <b>{t('Score comparison')}</b>
                {ranked.slice(0, 10).map((d) => (
                  <div key={d.district_id} className="stack-sm" style={{ gap: 2 }}>
                    <div className="row small"><span>{d.rank}. {t(d.district_name)}</span><span className="spacer" /><b>{d.score}</b></div>
                    <Contribution c={d.contributions} />
                  </div>
                ))}
                <div className="row wrap small" style={{ gap: 8 }}>{PARTS.map(([k, l, color]) => <span key={k} className="row" style={{ gap: 4 }}><i className="dot" style={{ background: color }} />{t(l)}</span>)}</div>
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
