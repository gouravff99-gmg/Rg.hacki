import { useState } from 'react';
import { useApi } from '../lib/hooks.js';
import { qs } from '../lib/api.js';
import { HEAT_COLORS } from './MapView.jsx';
import { BarList } from './Charts.jsx';

import { t } from '../lib/i18n.jsx';
/** Heatmap filter state + data from /api/map/heat (real complaint coordinates only). */
export function useHeat(initial = {}) {
  const [f, setF] = useState({ measure: 'all', category: '', damage: '', from: '', to: '', cell_m: '500', state: '', district: '', taluk: '', town: '', locality: '', severity: '', status: '', ...initial });
  const [cell, setCell] = useState(null);
  const res = useApi(`/map/heat${qs(f)}`);
  return { f, set: (patch) => { setCell(null); setF((x) => ({ ...x, ...patch })); }, data: res.data, loading: res.loading, cell, setCell };
}

export function HeatPanel({ heat, categories, damageCategories = [] }) {
  const { f, set, data } = heat;
  const tot = data?.totals;
  const measures = [['all', 'Total complaints', tot?.all], ['open', 'Unresolved', tot?.open], ['overdue', 'Overdue', tot?.overdue]];
  return (
    <section className="card card-pad stack-sm">
      <div className="row wrap">
        <div className="seg" role="radiogroup" aria-label={t('What to map')}>
          {measures.map(([k, label, n]) => <button key={k} type="button" role="radio" aria-checked={f.measure === k} onClick={() => set({ measure: k })}>{label}{n !== undefined ? ` · ${n}` : ''}</button>)}
        </div>
        <span className="spacer" />
        <select className="select select-sm" style={{ width: 'auto' }} value={f.category} onChange={(e) => set({ category: e.target.value })} aria-label={t('Category')}>
          <option value="">{t('All categories')}</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {damageCategories.length > 0 && (
          <select className="select select-sm" style={{ width: 'auto' }} value={f.damage} onChange={(e) => set({ damage: e.target.value })} aria-label={t('Road damage type')}>
            <option value="">{t('Any damage type')}</option>
            {damageCategories.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
          </select>
        )}
        <label className="small row">{t('From')} <input className="input input-sm" type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} style={{ width: 150 }} /></label>
        <label className="small row">{t('To')} <input className="input input-sm" type="date" value={f.to} onChange={(e) => set({ to: e.target.value })} style={{ width: 150 }} /></label>
      </div>
      <div className="row wrap">
        <GeoSelect label={t('State')} value={f.state} options={data?.options?.states} onChange={(v) => set({ state: v })} />
        <select className="select select-sm" style={{ width: 'auto' }} value={f.district} onChange={(e) => set({ district: e.target.value, taluk: '', town: '', locality: '' })} aria-label={t('District')}>
          <option value="">{t('All districts')}</option>
          {(data?.options?.districts || []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <GeoSelect label={t('Taluk')} value={f.taluk} options={data?.options?.taluks} onChange={(v) => set({ taluk: v })} />
        <GeoSelect label={t('City / town / village')} value={f.town} options={data?.options?.towns} onChange={(v) => set({ town: v })} />
        <GeoSelect label={t('Locality')} value={f.locality} options={data?.options?.localities} onChange={(v) => set({ locality: v })} />
        <select className="select select-sm" style={{ width: 'auto' }} value={f.severity} onChange={(e) => set({ severity: e.target.value })} aria-label={t('Severity')}>
          <option value="">{t('Any severity')}</option><option value="low">{t('Low')}</option><option value="moderate">{t('Moderate')}</option><option value="high">{t('High')}</option>
        </select>
        <select className="select select-sm" style={{ width: 'auto' }} value={f.status} onChange={(e) => set({ status: e.target.value })} aria-label={t('Status')}>
          <option value="">{t('Any status')}</option><option value="submitted">{t('Submitted')}</option><option value="under_review">{t('Under review')}</option><option value="assigned">{t('Assigned')}</option><option value="in_progress">{t('In progress')}</option><option value="resolved">{t('Resolved')}</option>
        </select>
        {['state', 'district', 'taluk', 'town', 'locality', 'severity', 'status', 'category', 'damage'].some((k) => f[k]) && <button type="button" className="btn btn-ghost btn-sm" onClick={() => set({ state: '', district: '', taluk: '', town: '', locality: '', severity: '', status: '', category: '', damage: '' })}>{t('Clear filters')}</button>}
        <span className="spacer" />
        <select className="select select-sm" style={{ width: 'auto' }} value={f.cell_m} onChange={(e) => set({ cell_m: e.target.value })} aria-label={t('Area size')}>
          <option value="250">{t('250 m areas')}</option><option value="500">{t('500 m areas')}</option><option value="1000">{t('1 km areas')}</option><option value="5000">{t('5 km areas')}</option>
        </select>
      </div>
    </section>
  );
}

function GeoSelect({ label, value, options = [], onChange }) {
  return (
    <select className="select select-sm" style={{ width: 'auto', maxWidth: 200 }} value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} disabled={!options.length && !value}>
      <option value="">{options.length || value ? `All · ${label}` : `${label}: no data yet`}</option>
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}

/** Counts per category and per locality; picking a locality filters (and so zooms) the map to it. */
export function LocalityExplorer({ heat }) {
  const { data, f, set } = heat;
  if (!data) return null;
  return (
    <section className="card card-pad stack-sm">
      <div className="row wrap"><b>{t('Complaints by category')}</b><span className="spacer" /><span className="badge badge-outline">{t('Live data from this application')}</span></div>
      <BarList rows={(data.by_category || []).map((c) => ({ key: c.name, n: c.n }))} />
      <b style={{ marginTop: 8 }}>{t('Localities')}</b>
      {!data.localities?.length ? <p className="small muted">{t('No complaints with a recorded locality match these filters yet.')}</p> : (
        <div className="kb-table-wrap">
          <table className="kb-table">
            <thead><tr><th>{t('Locality')}</th><th>{t('District')}</th><th>{t('Total')}</th><th>{t('Open')}</th><th>{t('Overdue')}</th><th>{t('Top categories')}</th><th /></tr></thead>
            <tbody>{data.localities.map((l) => (
              <tr key={`${l.name}|${l.district}`} style={f.locality === l.name ? { background: 'var(--surface-sunk)' } : undefined}>
                <td><b>{l.name}</b>{l.taluk ? <div className="small muted">{l.taluk}</div> : null}</td><td>{l.district || '—'}</td><td>{l.total}</td><td>{l.open}</td><td>{l.overdue}</td>
                <td className="small">{l.categories.slice(0, 3).map((c) => `${c.name} (${c.n})`).join(', ')}</td>
                <td>{f.locality === l.name ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => set({ locality: '' })}>{t('Show all')}</button>
                  : <button type="button" className="btn btn-sm" onClick={() => set({ locality: l.name })} disabled={!l.center}>{l.center ? 'Zoom in' : 'No map pin'}</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <p className="small muted">{t('These are real citizen complaints recorded in this application only. No demonstration or external records are mixed in.')}</p>
    </section>
  );
}

export function HeatLegend({ data }) {
  if (!data) return null;
  const th = data.thresholds;
  return (
    <section className="card card-pad stack-sm">
      <b className="small">Concentration per {data.cell_m >= 1000 ? `${data.cell_m / 1000} km` : `${data.cell_m} m`} area</b>
      <div className="heat-legend">
        <span><i style={{ background: HEAT_COLORS.low }} />Lower · 1{th.moderate > 2 ? `–${th.moderate - 1}` : ''}</span>
        <span><i style={{ background: HEAT_COLORS.moderate }} />Moderate · {th.moderate}{th.high - 1 > th.moderate ? `–${th.high - 1}` : ''}</span>
        <span><i style={{ background: HEAT_COLORS.high }} />High · {th.high}+</span>
      </div>
      <p className="small muted">{t('Levels scale with the busiest area (high ≥ 67% of it, minimum 3; moderate ≥ 34%, minimum 2). Rejected complaints are excluded.')}</p>
      <p className="small"><b>{data.located}</b> {t('mapped ·')} <b>{data.unlocated}</b> {t('without coordinates (not shown on the map)')}</p>
      {data.located === 0 && <p className="small muted">{t('No located complaints match these filters, so there are no hotspots to show.')}</p>}
    </section>
  );
}
