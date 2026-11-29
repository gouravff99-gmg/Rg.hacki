import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Trophy, Medal, MapPin, LocateFixed, Search, TrendingUp, TrendingDown, Minus, Info, FlaskConical, Database, ChevronDown, Navigation, ArrowLeft, Download, ExternalLink } from 'lucide-react';
import { api } from '../lib/api.js';
import { useApi } from '../lib/hooks.js';
import { useAuth } from '../lib/auth.jsx';
import { hours } from '../lib/format.js';
import { t, LanguageSwitcher } from '../lib/i18n.jsx';
import { Brand } from '../components/Shell.jsx';
import { TextSize } from '../components/TextSize.jsx';
import { Skeleton, Empty } from '../components/ui.jsx';
import { PerformanceMap } from '../components/PerformanceMap.jsx';
import { bandStyle, useCountUp, withTransition, nearestDistrict, matchesDistrict } from '../lib/performance.js';

const PAGE = 15;
const KEY = 'jansuvidha.my-district';
const pct = (x) => (x === null || x === undefined ? '—' : `${Math.round(x * 100)}%`);
const COMPONENTS = [
  ['sla_compliance', 'SLA compliance', 'Resolved within the promised time'],
  ['resolution_rate', 'Resolution rate', 'Complaints resolved out of all received'],
  ['speed', 'Resolution speed', 'How quickly complaints are fixed (median time)'],
  ['pending_performance', 'Pending complaints', 'Few complaints left open past their deadline'],
  ['reopen_free', 'Not reopened', 'Fixes that held: citizens did not reopen them'],
];
const MEDAL = { 1: ['gold', 'Gold'], 2: ['silver', 'Silver'], 3: ['bronze', 'Bronze'] };
const SORTS = [['score', 'Performance score'], ['sla_compliance', 'SLA compliance'], ['resolution_rate', 'Resolution rate']];
const DEMO_LABEL = 'DEMO DATA — SIMULATED RESULTS — NOT OFFICIAL GOVERNMENT STATISTICS';
const detailPath = (embedded, d) => `${embedded ? '/app' : ''}/rankings/district/${encodeURIComponent(d.code || d.district_name)}`;
/** Demo label used on the leaderboard, map, detail page, charts and exports. */
export function DemoLabel({ compact = false }) {
  return compact ? <div className="demo-label" role="note"><FlaskConical size={16} aria-hidden /><b>{t(DEMO_LABEL)}</b></div>
    : <div className="synthetic-banner" role="note"><FlaskConical size={18} aria-hidden /><div><b>{t(DEMO_LABEL)}</b> {t('District names are real; every complaint figure and score on this page is simulated to demonstrate the ranking.')}</div></div>;
}
/** CSV export of the leaderboard; the demo label is the first line so it travels with the file. */
function exportCsv(data, rows) {
  const esc = (v) => (/[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ''));
  const head = ['Rank', 'District code', 'District', 'Score', 'Band', 'Total complaints', 'Resolved', 'Pending', 'Under review', 'Reopened', 'Resolution rate %', 'SLA compliance %', 'Avg resolution (days)'];
  const lines = [data.synthetic ? DEMO_LABEL : data.label, `Reporting period: ${data.period.from} to ${data.period.to}; generated ${data.generated_at}`, head.join(',')];
  for (const d of rows) lines.push([d.rank ?? '', d.code, d.district_name, d.score, d.band ?? '', d.total, d.resolved, d.pending, d.under_review, d.reopened,
    d.resolution_rate == null ? '' : Math.round(d.resolution_rate * 1000) / 10, d.sla_compliance == null ? '' : Math.round(d.sla_compliance * 1000) / 10,
    d.avg_resolution_hours == null ? '' : Math.round(d.avg_resolution_hours / 2.4) / 10].map(esc).join(','));
  const url = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `district-rankings${data.synthetic ? '-DEMO' : ''}-${data.period.to}.csv` });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const readSaved = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
const save = (v) => { try { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch { /* private mode */ } };

function Score({ value, className = '' }) {
  const v = useCountUp(value);
  return <span className={className}>{value === null || value === undefined ? '—' : v.toFixed(1)}</span>;
}

function Trend({ pp }) {
  if (pp === null || pp === undefined) return <span className="muted small">{t('No trend yet')}</span>;
  const Icon = pp > 0 ? TrendingUp : pp < 0 ? TrendingDown : Minus;
  return <span className="trend" data-dir={pp > 0 ? 'up' : pp < 0 ? 'down' : 'flat'}><Icon size={14} aria-hidden />{pp > 0 ? '+' : ''}{pp} {t('pts SLA, last 30 days')}</span>;
}

function Band({ d }) {
  const b = bandStyle(d.band);
  return <span className="band-tag"><i style={{ background: b.color }} aria-hidden />{t(b.label)}</span>;
}

function Bar({ value, color = 'var(--accent)' }) {
  return <span className="perf-bar" aria-hidden><i style={{ width: `${Math.max(0, Math.min(100, value || 0))}%`, background: color }} /></span>;
}

/** Gold / silver / bronze cards. */
function Podium({ top }) {
  if (!top.length) return null;
  return (
    <ol className="podium stagger" aria-label={t('Top three districts')}>
      {top.map((d) => {
        const [cls, label] = MEDAL[d.rank];
        return (
          <li key={d.district_name} className={`podium-card ${cls}`}>
            <div className="row" style={{ gap: 8 }}><span className="medal" aria-hidden><Medal size={18} /></span><span className="small" style={{ fontWeight: 700 }}>{t(label)} · #{d.rank}</span></div>
            <div><div className="podium-name">{t(d.district_name)}</div><div className="small muted">{t(d.state)}</div></div>
            <div className="podium-score"><Score value={d.score} /><span className="small muted"> / 100</span></div>
            <dl className="podium-stats">
              <div><dt>{t('SLA compliance')}</dt><dd>{pct(d.sla_compliance)}</dd></div>
              <div><dt>{t('Resolution rate')}</dt><dd>{pct(d.resolution_rate)}</dd></div>
            </dl>
            {d.overall !== d.rank && <span className="small muted">#{d.overall} {t('overall')}</span>}
            <Trend pp={d.trend_pp} />
          </li>
        );
      })}
    </ol>
  );
}

/** Detailed performance card for one district (from the map or the leaderboard). */
export function DistrictCard({ d, data, actions }) {
  if (!d) return null;
  const st = data.states.find((s) => s.state === d.state);
  return (
    <div className="card card-pad stack-sm district-card" aria-live="polite">
      <div className="row wrap" style={{ gap: 8 }}>
        <div><div className="podium-name" style={{ fontSize: '1.25rem' }}>{t(d.district_name)}</div><div className="small muted">{t(d.state)}</div></div>
        <span className="spacer" />
        {d.rank ? <span className="rank-badge big">#{d.rank}</span> : <span className="small muted">{t('Not ranked: insufficient data')}</span>}
      </div>
      <div className="row wrap" style={{ gap: 12, alignItems: 'baseline' }}>
        <span className="podium-score"><Score value={d.score} /><span className="small muted"> / 100</span></span><Band d={d} />
        {st?.average_score !== null && st?.average_score !== undefined && d.rank && (
          <span className="small">{t('{state} average: {n}', { state: t(d.state), n: st.average_score })} ({d.score >= st.average_score ? '+' : ''}{Math.round((d.score - st.average_score) * 10) / 10})</span>
        )}
      </div>
      <dl className="stat-grid">
        <div><dt>{t('Complaints')}</dt><dd>{d.total}</dd></div>
        <div><dt>{t('Resolved')}</dt><dd>{d.resolved}</dd></div>
        <div><dt>{t('Pending')}</dt><dd>{d.pending}</dd></div>
        <div><dt>{t('Under review')}</dt><dd>{d.under_review ?? 0}</dd></div>
        <div><dt>{t('Reopened')}</dt><dd>{d.reopened}</dd></div>
        <div><dt>{t('SLA compliance')}</dt><dd>{pct(d.sla_compliance)}</dd></div>
        <div><dt>{t('Resolution rate')}</dt><dd>{pct(d.resolution_rate)}</dd></div>
        <div><dt>{t('Average resolution time')}</dt><dd>{hours(d.avg_resolution_hours)}</dd></div>
      </dl>
      <div className="stack-sm" style={{ gap: 6 }}>
        {COMPONENTS.map(([k, l]) => (
          <div key={k} className="comp-row"><span className="small">{t(l)} <span className="muted">({Math.round(data.weights[k] * 100)}%)</span></span><Bar value={d.component_scores?.[k]} color={bandStyle(d.band).color} /><b className="small">{d.component_scores?.[k] ?? '—'}</b></div>
        ))}
      </div>
      {actions}
    </div>
  );
}

function YourDistrict({ d, data, how, onPick, onChange }) {
  if (!d) return null;
  const ranked = data.districts.filter((x) => x.rank).length;
  const near = d.nearby.map((n) => data.districts.find((x) => x.district_name === n)).filter(Boolean);
  const st = data.states.find((s) => s.state === d.state);
  const statePeers = data.districts.filter((x) => x.state === d.state && x.rank);
  const statePos = statePeers.findIndex((x) => x.district_name === d.district_name) + 1;
  return (
    <section className="your-district card" aria-labelledby="yd-title">
      <div className="card-pad stack-sm">
        <div className="row wrap" style={{ gap: 8 }}>
          <span className="eyebrow"><MapPin size={14} aria-hidden /> {t('Your district')} · {t(how)}</span><span className="spacer" />
          <button type="button" className="btn btn-sm btn-ghost" onClick={onChange}>{t('Change')}</button>
        </div>
        <h2 id="yd-title" className="yd-headline">
          {d.rank ? t('Your district is currently ranked #{n}.', { n: d.rank }) : t('Your district does not have enough complaints for a rank yet.')}
        </h2>
        <p className="small muted" style={{ margin: 0 }}>
          {t(d.district_name)}, {t(d.state)}{d.rank ? ` · ${t('out of {n} ranked districts', { n: ranked })}` : ''}{statePos ? ` · #${statePos} ${t('in {state}', { state: t(d.state) })}` : ''}
        </p>
        <div className="yd-grid">
          <div className="yd-score"><span className="small muted">{t('Performance score')}</span><span className="podium-score"><Score value={d.score} /><span className="small muted"> / 100</span></span><Band d={d} /></div>
          <div><span className="small muted">{t('Compared with the state average')}</span>
            {st?.average_score !== null && st?.average_score !== undefined ? (
              <b className={d.score >= st.average_score ? 'good-text' : 'bad-text'}>{d.score >= st.average_score ? t('{n} points above', { n: Math.round((d.score - st.average_score) * 10) / 10 }) : t('{n} points below', { n: Math.round((st.average_score - d.score) * 10) / 10 })}</b>
            ) : <b>—</b>}
            <span className="small muted">{t('{state} average: {n}', { state: t(d.state), n: st?.average_score ?? '—' })}</span></div>
          <div><span className="small muted">{t('Complaints resolved')}</span><b>{d.resolved} / {d.total}</b><span className="small muted">{pct(d.resolution_rate)} · {t('SLA')} {pct(d.sla_compliance)}</span></div>
        </div>
        {near.length > 0 && (
          <div className="stack-sm" style={{ gap: 6 }}>
            <span className="small muted">{t('Nearby districts')}</span>
            <ul className="nearby">
              {[d, ...near].sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9)).map((x) => (
                <li key={x.district_name} className={x === d ? 'me' : undefined}>
                  <button type="button" onClick={() => onPick(x.district_name)}><span className="rank-badge">{x.rank ? `#${x.rank}` : '—'}</span><span className="grow">{t(x.district_name)}{x === d ? ` (${t('yours')})` : ''}</span><b>{x.rank ? x.score : '—'}</b></button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

function DistrictPicker({ data, onPick, onLocate, locating, locError }) {
  const states = [...new Set(data.districts.map((d) => d.state))].sort();
  return (
    <section className="card card-pad stack-sm your-district" aria-labelledby="pick-title">
      <h2 id="pick-title" className="yd-headline" style={{ fontSize: '1.2rem' }}>{t('How is your district doing?')}</h2>
      <p className="small muted" style={{ margin: 0 }}>{t('Choose your district, or use your location. Your location stays on your device and is only used to find the nearest district.')}</p>
      <div className="row wrap" style={{ gap: 8 }}>
        <select className="select" style={{ maxWidth: 320 }} defaultValue="" onChange={(e) => e.target.value && onPick(e.target.value, 'chosen by you')} aria-label={t('Choose your district')}>
          <option value="">{t('Choose your district')}</option>
          {states.map((s) => <optgroup key={s} label={t(s)}>{data.districts.filter((d) => d.state === s).map((d) => <option key={d.district_name} value={d.district_name}>{t(d.district_name)}</option>)}</optgroup>)}
        </select>
        <button type="button" className="btn" onClick={onLocate} disabled={locating}><LocateFixed aria-hidden />{locating ? t('Finding your district…') : t('Use my location')}</button>
      </div>
      {locError && <p className="small" role="alert" style={{ color: 'var(--warn)', margin: 0 }}>{t(locError)}</p>}
    </section>
  );
}

/** "District Performance Rankings": public (no sign-in) and inside the app. */
export function RankingsView({ embedded = false }) {
  const { data, error } = useApi('/public/districts/ranking', { interval: 60000 });
  const [geo, setGeo] = useState(null);
  const [params, setParams] = useSearchParams();
  const [state, setState] = useState(params.get('state') || '');
  const [q, setQ] = useState('');
  const [sortBy, setSortBy] = useState(params.get('sort') || 'score');
  const [band, setBand] = useState(params.get('band') || '');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(params.get('district') || null);
  const [mine, setMine] = useState(() => { const s = readSaved(); return s ? { name: s, how: 'chosen by you' } : null; });
  const [picking, setPicking] = useState(false);
  const [locating, setLocating] = useState(false);
  const [locError, setLocError] = useState(null);
  const listRef = useRef(null);

  useEffect(() => { api.get('/public/geo/districts').then(setGeo).catch(() => setGeo(false)); }, []);
  // Saved choice > the citizen's latest complaint > location already permitted (never prompts on load).
  useEffect(() => {
    if (!data || mine) return;
    if (data.my_district && data.districts.some((d) => d.district_name === data.my_district)) { setMine({ name: data.my_district, how: 'from your latest complaint' }); return; }
    navigator.permissions?.query({ name: 'geolocation' }).then((p) => { if (p.state === 'granted') locate(true); }).catch(() => {});
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  function locate(silent = false) {
    if (!navigator.geolocation) { if (!silent) setLocError('Location is not available in this browser. Please choose your district.'); return; }
    setLocating(true); setLocError(null);
    navigator.geolocation.getCurrentPosition((pos) => {
      setLocating(false);
      const name = nearestDistrict(data.districts, pos.coords.latitude, pos.coords.longitude);
      if (name) { setMine({ name, how: 'from your location (approximate)' }); setPicking(false); }
      else if (!silent) setLocError('Your location is not near any district in this ranking. Please choose your district.');
    }, () => { setLocating(false); if (!silent) setLocError('Location permission was not given. You can choose your district instead.'); }, { timeout: 10000, maximumAge: 600000 });
  }
  const pickMine = (name, how) => { save(how === 'chosen by you' ? name : null); setMine({ name, how }); setPicking(false); select(name); };

  const states = useMemo(() => (data ? data.states.map((s) => s.state).sort() : []), [data]);
  const visible = useMemo(() => {
    if (!data) return [];
    const list = data.districts.filter((d) => (!state || d.state === state) && (!band || d.band === band) && matchesDistrict(d, q));
    // Sorting by SLA or resolution rate re-orders the list; the rank shown is always the overall rank from the score.
    return sortBy === 'score' ? list : [...list].sort((a, b) => (b[sortBy] ?? -1) - (a[sortBy] ?? -1) || (a.rank ?? 1e9) - (b.rank ?? 1e9));
  }, [data, state, q, band, sortBy]);
  const inState = useMemo(() => (data ? data.districts.filter((d) => !state || d.state === state) : []), [data, state]);
  const top = inState.filter((d) => d.rank).slice(0, 3).map((d, i) => ({ ...d, rank: i + 1, overall: d.rank }));
  const sel = data?.districts.find((d) => d.district_name === selected) || null;
  // A district passed in the link (?district=) may be past the first page: expand to it and scroll it into view once.
  const linked = useRef(params.get('district'));
  useEffect(() => {
    if (!data || !linked.current) return;
    const idx = visible.findIndex((d) => d.district_name === linked.current);
    linked.current = null;
    if (idx < 0) return;
    if (idx >= PAGE) setPage(Math.ceil((idx + 1) / PAGE));
    setTimeout(() => document.getElementById(`lb-${visible[idx].district_name}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 300);
  }, [data, visible]);
  const my = data?.districts.find((d) => d.district_name === mine?.name) || null;

  function select(name) {
    setSelected(name);
    const next = new URLSearchParams(params); if (name) next.set('district', name); else next.delete('district'); setParams(next, { replace: true });
    if (!data) return;
    const idx = visible.findIndex((d) => d.district_name === name);
    if (idx >= page * PAGE) setPage(Math.ceil((idx + 1) / PAGE));
    requestAnimationFrame(() => document.getElementById(`lb-${name}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }
  const setParam = (k, v) => { const n = new URLSearchParams(params); if (v) n.set(k, v); else n.delete(k); setParams(n, { replace: true }); };
  const changeSort = (v) => withTransition(() => { setSortBy(v); setPage(1); setParam('sort', v === 'score' ? '' : v); });
  const changeBand = (v) => withTransition(() => { setBand(v); setPage(1); setParam('band', v); });
  const changeState = (v) => withTransition(() => { setState(v); setPage(1); const n = new URLSearchParams(params); if (v) n.set('state', v); else n.delete('state'); setParams(n, { replace: true }); });

  const body = (
    <div className="rankings stack">
      <div className="page-head">
        <div><h1>{t('District Performance Rankings')}</h1><p>{t('See how districts are performing in resolving public complaints.')}</p></div>
      </div>
      {error && <div className="notice warn">{t('Rankings could not be loaded. Please try again.')}</div>}
      {!data && !error && <Skeleton h={320} />}
      {data && (
        <>
          {data.synthetic ? <DemoLabel /> : (
            <div className="notice info"><Database aria-hidden /><span><b>{t('Source: complaints recorded in JAN SUVIDHA.')}</b> {t('Computed by this application; not official government statistics.')}</span></div>
          )}
          <p className="small muted" style={{ margin: 0 }}>{t('Reporting period')}: {data.period.from} – {data.period.to} · {t('Updated')} {new Date(data.generated_at).toLocaleString()}</p>

          {my && !picking ? <YourDistrict d={my} data={data} how={mine.how} onPick={select} onChange={() => setPicking(true)} />
            : <DistrictPicker data={data} onPick={pickMine} onLocate={() => locate(false)} locating={locating} locError={locError} />}

          <div className="row wrap rank-filters" style={{ gap: 8 }}>
            {states.length > 1 && (
              <select className="select" style={{ maxWidth: 240 }} value={state} onChange={(e) => changeState(e.target.value)} aria-label={t('State')}>
                <option value="">{t('All states')}</option>{states.map((s) => <option key={s} value={s}>{t(s)}</option>)}
              </select>
            )}
            <select className="select" style={{ maxWidth: 240 }} value={sortBy} onChange={(e) => changeSort(e.target.value)} aria-label={t('Sort by')}>
              {SORTS.map(([k, l]) => <option key={k} value={k}>{t('Sort by')}: {t(l)}</option>)}
            </select>
            <select className="select" style={{ maxWidth: 240 }} value={band} onChange={(e) => changeBand(e.target.value)} aria-label={t('Performance category')}>
              <option value="">{t('All performance categories')}</option>{(data.bands || []).map((b) => <option key={b.key} value={b.key}>{t(b.label)}</option>)}
            </select>
            <div className="search-inline"><Search size={16} aria-hidden /><input className="input" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder={t('Search or compare a district')} aria-label={t('Search or compare a district')} /></div>
          </div>

          <h2 className="section-title"><Trophy size={18} aria-hidden /> {state || states.length === 1 ? t('Top districts in {state}', { state: t(state || states[0]) }) : t('Top districts')}</h2>
          <Podium top={top} />

          <div className="rank-layout">
            <section className="card lb-card" aria-labelledby="lb-title">
              <div className="card-head"><h3 id="lb-title">{t('Complete leaderboard')}</h3><span className="spacer" /><span className="small muted">{visible.length} {t('districts')}</span>
                <button type="button" className="btn btn-sm" onClick={() => exportCsv(data, visible)}><Download aria-hidden />{t('Export CSV')}</button></div>
              {data.synthetic && <div style={{ padding: '0 16px' }}><DemoLabel compact /></div>}
              {!visible.length ? <Empty icon={Info} title={t('No matching district')}>{t('Try another name or state.')}</Empty> : (
                <>
                  <div className="lb-head" aria-hidden><span>#</span><span>{t('District')}</span><span>{t('Overall score')}</span><span>{t('Resolution rate')}</span><span>{t('SLA compliance')}</span><span>{t('Total complaints')}</span><span>{t('Pending')}</span><span>{t('Performance')}</span></div>
                  <ol className="leaderboard" ref={listRef}>
                    {visible.slice(0, page * PAGE).map((d) => (
                      <li key={d.district_name} id={`lb-${d.district_name}`} style={{ viewTransitionName: `lb-${d.district_name.replace(/[^A-Za-z0-9]/g, '')}` }}
                        className={`${d.district_name === selected ? 'is-selected' : ''} ${d.district_name === mine?.name ? 'is-mine' : ''}`}>
                        <button type="button" onClick={() => select(d.district_name)} aria-pressed={d.district_name === selected} aria-label={`${d.rank ? `#${d.rank}` : t('Not ranked')} ${d.district_name}, ${d.state}, ${t('score')} ${d.score}`}>
                          <span className={`rank-badge ${d.rank <= 3 ? MEDAL[d.rank]?.[0] || '' : ''}`}>{d.rank ? `#${d.rank}` : '—'}</span>
                          <span className="lb-name"><b>{t(d.district_name)}</b>{d.district_name === mine?.name && <span className="you-tag">{t('Your district')}</span>}<span className="small muted">{t(d.state)}</span></span>
                          <span className="lb-score"><b>{d.rank ? d.score : '—'}</b><Bar value={d.score} color={bandStyle(d.band).color} /></span>
                          <span className="lb-stat s1" data-label={t('Resolution rate')}>{pct(d.resolution_rate)}</span>
                          <span className="lb-stat s2" data-label={t('SLA compliance')}>{pct(d.sla_compliance)}</span>
                          <span className="lb-stat s3" data-label={t('Total complaints')}>{d.total}</span>
                          <span className="lb-stat s4" data-label={t('Pending')}>{d.pending}</span>
                          <span className="lb-band"><Band d={d} /></span>
                        </button>
                      </li>
                    ))}
                  </ol>
                  {visible.length > page * PAGE && <div className="card-pad" style={{ paddingTop: 8 }}><button type="button" className="btn" onClick={() => setPage(page + 1)}><ChevronDown aria-hidden />{t('Show more ({n} more)', { n: visible.length - page * PAGE })}</button></div>}
                </>
              )}
            </section>
            <aside className="stack rank-aside">
              {data.synthetic && <DemoLabel compact />}
              {geo === null ? <Skeleton h={380} /> : geo === false ? <div className="notice warn">{t('District boundary data is not available, so the map is not shown. The leaderboard is unaffected.')}</div>
                : <PerformanceMap districts={inState} geo={geo} selected={selected} onSelect={select} height={380} />}
              {sel ? <DistrictCard d={sel} data={data} actions={(
                <div className="row wrap" style={{ gap: 8 }}>
                  <Link className="btn btn-sm btn-primary" to={detailPath(embedded, sel)}><ExternalLink aria-hidden />{t('View full details')}</Link>
                  {sel.district_name !== mine?.name && <button type="button" className="btn btn-sm" onClick={() => pickMine(sel.district_name, 'chosen by you')}><MapPin aria-hidden />{t('Set as my district')}</button>}
                  {embedded && <Link className="btn btn-sm" to={`/app/heatmap?layer=performance&district=${encodeURIComponent(sel.district_name)}`}><Navigation aria-hidden />{t('Open on the heatmap')}</Link>}
                </div>
              )} /> : <p className="small muted">{t('Select a district on the map or in the leaderboard to see its performance card.')}</p>}
            </aside>
          </div>

          <details className="card card-pad methodology">
            <summary><Info size={16} aria-hidden /> <b>{t('How the ranking is calculated')}</b></summary>
            <div className="stack-sm" style={{ marginTop: 12 }}>
              <p className="small" style={{ margin: 0 }}>{t('Every district gets a score from 0 to 100. Each part below is measured from 0 to 100, where higher is better, and weighted:')}</p>
              <ul className="method-list">{COMPONENTS.map(([k, l, help]) => <li key={k}><b>{Math.round(data.weights[k] * 100)}%</b><span><b>{t(l)}</b> — {t(help)}</span></li>)}</ul>
              <p className="small muted" style={{ margin: 0 }}>{t('Districts are compared by rates, not by how many complaints they receive, so large and small districts are treated fairly. Districts with fewer than {n} complaints are shown as "Insufficient data" and are not ranked.', { n: data.min_complaints })}</p>
              <details><summary className="small">{t('Exact formula')}</summary><ol className="small" style={{ margin: '8px 0 0', paddingLeft: 18, display: 'grid', gap: 4 }}>{data.methodology.map((m) => <li key={m}>{m}</li>)}</ol></details>
            </div>
          </details>
        </>
      )}
    </div>
  );
  return embedded ? body : <PublicFrame>{body}</PublicFrame>;
}

/** Six monthly scores as an accessible bar chart (values are printed, colour is never the only cue). */
function HistoryChart({ history, bands, demo }) {
  const tone = (s) => bandStyle(s === null ? null : (bands.find((b) => s >= b.min) || {}).key).color;
  return (
    <figure className="hist-fig" style={{ margin: 0 }}>
      {demo && <figcaption className="small" style={{ fontWeight: 700, color: 'var(--warn)' }}>{t(DEMO_LABEL)}</figcaption>}
      <div className="hist" role="img" aria-label={history.map((h) => `${h.month}: ${h.score ?? '—'}`).join(', ')}>
        {history.map((h) => (
          <div key={h.month} className="hist-col"><span className="small">{h.score ?? '—'}</span><i style={{ height: `${h.score ?? 0}%`, background: tone(h.score) }} /><span className="small muted">{h.month.slice(5)}/{h.month.slice(2, 4)}</span></div>
        ))}
      </div>
    </figure>
  );
}

/** Full district page: every figure, category breakdown, comparison with the state average, performance history. */
export function DistrictDetail({ embedded = false }) {
  const { code } = useParams();
  const navigate = useNavigate();
  const { data, error } = useApi('/public/districts/ranking', { interval: 60000 });
  const d = data?.districts.find((x) => x.code === code || x.district_name === code);
  const st = d && data.states.find((s) => s.state === d.state);
  const avg = (k) => { const r = data.districts.filter((x) => x.rank && x[k] != null); return r.length ? r.reduce((a, x) => a + x[k], 0) / r.length : null; };
  const back = `${embedded ? '/app' : ''}/rankings${d ? `?district=${encodeURIComponent(d.district_name)}` : ''}`;
  const cmp = (label, mine, mean, fmt, higherBetter = true) => {
    const diff = mine == null || mean == null ? null : mine - mean;
    const good = diff == null ? null : (higherBetter ? diff >= 0 : diff <= 0);
    return <tr key={label}><td>{t(label)}</td><td><b>{fmt(mine)}</b></td><td>{fmt(mean)}</td><td className={good == null ? '' : good ? 'good-text' : 'bad-text'}>{diff == null ? '—' : `${diff >= 0 ? '+' : '−'}${fmt(Math.abs(diff))}`}</td></tr>;
  };
  const body = (
    <div className="rankings stack">
      <div className="row"><button type="button" className="btn btn-ghost" onClick={() => navigate(back)}><ArrowLeft aria-hidden />{t('Back to Rankings')}</button></div>
      {error && <div className="notice warn">{t('Rankings could not be loaded. Please try again.')}</div>}
      {!data && !error && <Skeleton h={320} />}
      {data && !d && <Empty icon={Info} title={t('District not found')}>{t('Try another name or state.')}</Empty>}
      {d && (
        <>
          <div className="page-head"><div><h1>{t(d.district_name)}</h1><p>{t(d.state)} · {d.code} · {t('Reporting period')}: {data.period.from} – {data.period.to}</p></div><span className="spacer" />
            {d.rank ? <span className="rank-badge big">#{d.rank}</span> : null}</div>
          {data.synthetic && <DemoLabel />}
          <div className="detail-grid">
            <div className="stack">
              <DistrictCard d={d} data={data} />
              <section className="card">
                <div className="card-head"><h3>{t('Category-wise complaints')}</h3></div>
                <div className="table-wrap"><table className="table">
                  <thead><tr><th>{t('Category')}</th><th>{t('Complaints')}</th><th>{t('Share')}</th><th>{t('Resolved')}</th><th>{t('Resolution rate')}</th></tr></thead>
                  <tbody>{(d.categories || []).map((c) => (
                    <tr key={c.category}><td><b>{t(c.category)}</b>{c.department ? <div className="small muted">{t(c.department)}</div> : null}</td><td>{c.complaints}</td>
                      <td style={{ minWidth: 120 }}><span className="row" style={{ gap: 6 }}><span className="perf-bar" style={{ flex: 1 }}><i style={{ width: `${(100 * c.complaints) / d.total}%`, background: 'var(--night-3)' }} /></span>{Math.round((100 * c.complaints) / d.total)}%</span></td>
                      <td>{c.resolved}</td><td>{pct(c.complaints ? c.resolved / c.complaints : null)}</td></tr>
                  ))}</tbody>
                </table></div>
              </section>
            </div>
            <aside className="stack">
              <section className="card card-pad stack-sm">
                <b>{t('Compared with the {state} average', { state: t(d.state) })}{data.synthetic ? ` (${t('simulated')})` : ''}</b>
                <table className="kb-table"><thead><tr><th /><th>{t(d.district_name)}</th><th>{t('Average')}</th><th>{t('Difference')}</th></tr></thead><tbody>
                  {cmp('Overall score', d.score, st?.average_score, (v) => (v == null ? '—' : Math.round(v * 10) / 10))}
                  {cmp('SLA compliance', d.sla_compliance, avg('sla_compliance'), (v) => (v == null ? '—' : `${Math.round(v * 1000) / 10}%`))}
                  {cmp('Resolution rate', d.resolution_rate, avg('resolution_rate'), (v) => (v == null ? '—' : `${Math.round(v * 1000) / 10}%`))}
                  {cmp('Average resolution time', d.avg_resolution_hours, avg('avg_resolution_hours'), (v) => (v == null ? '—' : `${Math.round(v / 2.4) / 10} d`), false)}
                </tbody></table>
              </section>
              {d.history?.length > 0 && (
                <section className="card card-pad stack-sm">
                  <b>{t('Performance history (score by month)')}</b>
                  <HistoryChart history={d.history} bands={data.bands} demo={data.synthetic} />
                  <Trend pp={d.trend_pp} />
                </section>
              )}
            </aside>
          </div>
        </>
      )}
    </div>
  );
  return embedded ? body : <PublicFrame>{body}</PublicFrame>;
}

function PublicFrame({ children }) {
  const { user } = useAuth();
  return (
    <div className="public-page">
      <header className="public-head">
        <Brand />
        <span className="spacer" />
        <TextSize />
        <LanguageSwitcher compact />
        {user ? <Link to="/app" className="btn btn-sm">{t('Open dashboard')}</Link> : <Link to="/login" className="btn btn-sm">{t('Sign in')}</Link>}
        <Link to={user ? '/app/complaints/new' : '/register'} className="btn btn-sm btn-accent">{t('Report an issue')}</Link>
      </header>
      <main className="public-main">{children}</main>
    </div>
  );
}

export default function Rankings() { return <RankingsView />; }
export function RankingsInApp() { return <RankingsView embedded />; }
export function DistrictDetailPublic() { return <DistrictDetail />; }
export function DistrictDetailInApp() { return <DistrictDetail embedded />; }
