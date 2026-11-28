import { useState } from 'react';
import { Link } from 'react-router-dom';
import { MapPinOff } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { useApi } from '../lib/hooks.js';
import { qs } from '../lib/api.js';
import { STATUS, catColor, ago } from '../lib/format.js';
import { ComplaintMap } from '../components/MapView.jsx';
import { StatusBadge, Empty, Skeleton, DemoBadge } from '../components/ui.jsx';

export default function MapPage() {
  const { user, meta } = useAuth();
  const [status, setStatus] = useState('open');
  const [category, setCategory] = useState('');
  const [selected, setSelected] = useState(null);
  const { data } = useApi(`/complaints${qs({ location: 1, pageSize: 500, status, category })}`);
  const items = data?.items || [];

  return (
    <>
      <div className="page-head">
        <div><h1>Complaint map</h1><p>{user.role === 'citizen' ? 'Your reported issues with a map pin.' : user.role === 'staff' ? 'Your department\'s complaints with a map pin.' : 'Every complaint with a map pin, colored by category.'}</p></div>
        <span className="spacer" />
        <select className="select select-sm" style={{ width: 'auto' }} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
          <option value="open">Open only</option><option value="">All statuses</option>
          {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select className="select select-sm" style={{ width: 'auto' }} value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category">
          <option value="">All categories</option>
          {meta?.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
      <div className="legend" style={{ marginBottom: 12 }}>
        {meta?.categories.map((c) => <span key={c.id}><i style={{ background: catColor(c.slug) }} />{c.name}</span>)}
      </div>
      <div className="map-layout">
        <div className="card map-list" role="list" aria-label="Complaints on map">
          {!data && <div className="card-body stack-sm"><Skeleton h={48} /><Skeleton h={48} /><Skeleton h={48} /></div>}
          {data && !items.length && <Empty icon={MapPinOff} title="Nothing to show">No complaints with a map pin match these filters.</Empty>}
          {items.map((c) => (
            <button key={c.id} role="listitem" className={`item${selected === c.code ? ' on' : ''}`} onClick={() => setSelected(c.code)}>
              <div className="row" style={{ gap: 8 }}>
                <i style={{ width: 9, height: 9, borderRadius: '50%', background: catColor(c.category_slug), flex: 'none' }} aria-hidden />
                <span className="code-pill">{c.code}</span>{c.is_demo ? <DemoBadge /> : null}<span className="spacer" /><StatusBadge status={c.status} />
              </div>
              <div style={{ fontWeight: 600, fontSize: 14, marginTop: 4 }}>{c.title}</div>
              <div className="small muted">{c.address} · {ago(c.created_at)}</div>
              {selected === c.code && <Link to={`/app/complaints/${c.code}`} className="small" style={{ fontWeight: 600, color: 'var(--accent-ink)' }}>Open complaint →</Link>}
            </button>
          ))}
        </div>
        <ComplaintMap items={items} selected={selected} onSelect={setSelected} tall />
      </div>
    </>
  );
}
