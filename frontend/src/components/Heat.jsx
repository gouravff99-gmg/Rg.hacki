import { useState } from 'react';
import { useApi } from '../lib/hooks.js';
import { qs } from '../lib/api.js';
import { HEAT_COLORS } from './MapView.jsx';

/** Heatmap filter state + data from /api/map/heat (real complaint coordinates only). */
export function useHeat(initial = {}) {
  const [f, setF] = useState({ measure: 'all', category: '', from: '', to: '', cell_m: '500', ...initial });
  const [cell, setCell] = useState(null);
  const res = useApi(`/map/heat${qs(f)}`);
  return { f, set: (patch) => { setCell(null); setF((x) => ({ ...x, ...patch })); }, data: res.data, loading: res.loading, cell, setCell };
}

export function HeatPanel({ heat, categories }) {
  const { f, set, data } = heat;
  const t = data?.totals;
  const measures = [['all', 'Total complaints', t?.all], ['open', 'Unresolved', t?.open], ['overdue', 'Overdue', t?.overdue]];
  return (
    <section className="card card-pad stack-sm">
      <div className="row wrap">
        <div className="seg" role="radiogroup" aria-label="What to map">
          {measures.map(([k, label, n]) => <button key={k} type="button" role="radio" aria-checked={f.measure === k} onClick={() => set({ measure: k })}>{label}{n !== undefined ? ` · ${n}` : ''}</button>)}
        </div>
        <span className="spacer" />
        <select className="select select-sm" style={{ width: 'auto' }} value={f.category} onChange={(e) => set({ category: e.target.value })} aria-label="Category">
          <option value="">All categories</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <label className="small row">From <input className="input input-sm" type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} style={{ width: 150 }} /></label>
        <label className="small row">To <input className="input input-sm" type="date" value={f.to} onChange={(e) => set({ to: e.target.value })} style={{ width: 150 }} /></label>
        <select className="select select-sm" style={{ width: 'auto' }} value={f.cell_m} onChange={(e) => set({ cell_m: e.target.value })} aria-label="Area size">
          <option value="250">250 m areas</option><option value="500">500 m areas</option><option value="1000">1 km areas</option><option value="5000">5 km areas</option>
        </select>
      </div>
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
      <p className="small muted">Levels scale with the busiest area (high ≥ 67% of it, minimum 3; moderate ≥ 34%, minimum 2). Rejected complaints are excluded.</p>
      <p className="small"><b>{data.located}</b> mapped · <b>{data.unlocated}</b> without coordinates (not shown on the map)</p>
      {data.located === 0 && <p className="small muted">No located complaints match these filters, so there are no hotspots to show.</p>}
    </section>
  );
}
