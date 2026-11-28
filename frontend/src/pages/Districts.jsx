import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Trophy, FlaskConical, TrendingUp, TrendingDown, Minus, Info } from 'lucide-react';
import { useApi } from '../lib/hooks.js';
import { hours } from '../lib/format.js';
import { Empty, Skeleton } from '../components/ui.jsx';

const pct = (x) => (x === null || x === undefined ? '—' : `${Math.round(x * 100)}%`);

function Trend({ pp }) {
  if (pp === null || pp === undefined) return <span className="muted">—</span>;
  const Icon = pp > 0 ? TrendingUp : pp < 0 ? TrendingDown : Minus;
  return <span className="row" style={{ gap: 4, color: pp > 0 ? 'var(--good)' : pp < 0 ? 'var(--critical)' : 'var(--ink-3)' }}><Icon size={14} aria-hidden />{pp > 0 ? '+' : ''}{pp} pp</span>;
}

export default function Districts() {
  const [synthetic, setSynthetic] = useState(false);
  const navigate = useNavigate();
  const { data } = useApi(`/admin/districts/ranking${synthetic ? '?synthetic=1' : ''}`);
  const ranked = data?.districts.filter((d) => d.rank) || [];
  const unranked = data?.districts.filter((d) => !d.rank) || [];
  return (
    <>
      <div className="page-head">
        <div><h1>District performance</h1><p>Ranking by how well complaints are resolved, not by how many are received.</p></div>
        <span className="spacer" />
        <div className="seg" role="radiogroup" aria-label="Data source">
          <button type="button" role="radio" aria-checked={!synthetic} onClick={() => setSynthetic(false)}>Real data</button>
          <button type="button" role="radio" aria-checked={synthetic} onClick={() => setSynthetic(true)}><FlaskConical size={14} aria-hidden /> Synthetic preview</button>
        </div>
      </div>
      {synthetic && <div className="synthetic-banner" role="alert"><FlaskConical size={18} aria-hidden /><div><b>SYNTHETIC DATA — for demonstrating the ranking method only.</b> Generated deterministically in memory, never stored, and not a statement about any real district.</div></div>}
      {!data && <Skeleton h={300} />}
      {data && (
        <div className="detail-grid">
          <section className="card">
            <div className="card-head"><h3><Trophy size={16} aria-hidden style={{ verticalAlign: -3 }} /> Ranking</h3><span className="spacer" />{!synthetic && data.without_district > 0 && <Link className="small" to="/app/complaints?district=none">{data.without_district} complaint{data.without_district > 1 ? 's' : ''} without a district</Link>}</div>
            {!ranked.length ? (
              <Empty icon={Info} title="Not enough data to rank districts">
                {`A district needs at least ${data.min_complaints} complaints (excluding rejected) to be ranked. Set the district on complaints from their detail page, or use the synthetic preview to see how the ranking works.`}
              </Empty>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>#</th><th>District</th><th>Score</th><th>Complaints</th><th>Resolved</th><th>Resolution rate</th><th>Median time</th><th>SLA compliance</th><th>Overdue</th><th>Still-broken</th><th>Trend (SLA)</th></tr></thead>
                  <tbody>
                    {ranked.map((d) => (
                      <tr key={d.district_id} style={{ cursor: synthetic ? 'default' : 'pointer' }} onClick={() => !synthetic && navigate(`/app/complaints?district=${d.district_id}`)}>
                        <td style={{ fontWeight: 700 }}>{d.rank}</td>
                        <td style={{ fontWeight: 600 }}>{d.district_name}</td>
                        <td><div className="score-cell"><span>{d.score}</span><i style={{ width: `${d.score}%` }} /></div></td>
                        <td>{d.total}</td><td>{d.resolved}</td><td>{pct(d.resolution_rate)}</td><td>{hours(d.median_resolution_hours)}</td>
                        <td>{pct(d.sla_compliance)}</td><td>{pct(d.overdue_rate)}</td><td>{pct(d.confirmed_unresolved_rate)}</td><td><Trend pp={d.trend_pp} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {unranked.length > 0 && (
              <div className="card-body small muted" style={{ borderTop: '1px solid var(--line)' }}>
                Not ranked (fewer than {data.min_complaints} complaints): {unranked.map((d) => `${d.district_name} (${d.total})`).join(', ')}
              </div>
            )}
          </section>
          <aside className="card card-pad stack-sm" style={{ position: 'sticky', top: 80 }}>
            <b>How the ranking works</b>
            <ol className="small" style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6 }}>{data.methodology.map((m) => <li key={m}>{m}</li>)}</ol>
          </aside>
        </div>
      )}
    </>
  );
}
