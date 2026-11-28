import { useState } from 'react';
import { Link } from 'react-router-dom';
import { MapPinOff, Navigation, Square, Users, FlaskConical } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { useApi } from '../lib/hooks.js';
import { api, qs } from '../lib/api.js';
import { useLiveTracking } from '../lib/device.js';
import { STATUS, catColor, ago } from '../lib/format.js';
import { ComplaintMap } from '../components/MapView.jsx';
import { StatusBadge, Empty, Skeleton, DemoBadge, Button, useToast } from '../components/ui.jsx';
import { HeatPanel, HeatLegend, useHeat } from '../components/Heat.jsx';

function LiveLocation({ live, fallbackCenter }) {
  const p = live.position;
  return (
    <section className={`card card-pad stack-sm live-panel${live.simulated ? ' sim' : ''}`}>
      <div className="row wrap">
        <span className="demo-flag">{live.simulated ? 'SIMULATED' : 'LIVE DEMO'}</span>
        <b>Live location demonstration</b>
        <span className="spacer" />
        {!live.tracking
          ? <Button size="sm" variant="primary" icon={Navigation} onClick={live.start}>Demonstrate Live Location</Button>
          : <Button size="sm" icon={Square} onClick={live.stop}>Stop tracking</Button>}
      </div>
      <p className="small muted">Uses your browser’s GPS only after you click, and stops when you click Stop or leave this page. Nothing is sent to the server.</p>
      {live.tracking && (
        <dl className="kv small" style={{ margin: 0 }} aria-live="polite">
          <dt>State</dt><dd>{live.simulated ? 'Simulated tracking (not real GPS)' : p ? 'Tracking your real GPS position' : 'Waiting for the first GPS fix…'}</dd>
          <dt>Latitude</dt><dd className="mono">{p ? p.lat.toFixed(6) : '—'}</dd>
          <dt>Longitude</dt><dd className="mono">{p ? p.lng.toFixed(6) : '—'}</dd>
          <dt>Accuracy</dt><dd>{p?.accuracy ? `±${p.accuracy} m` : live.simulated ? 'n/a (simulated)' : '—'}</dd>
          <dt>Updates</dt><dd>{live.updates}{p?.at ? ` · last ${new Date(p.at).toLocaleTimeString()}` : ''}</dd>
        </dl>
      )}
      {live.error && (
        <div className="notice">
          <span>{live.error}</span>
        </div>
      )}
      {(live.error || !live.supported) && !live.tracking && (
        <div className="row wrap">
          <Button size="sm" icon={FlaskConical} disabled={!fallbackCenter} onClick={() => live.startSimulated(fallbackCenter)}>Start simulated tracking</Button>
          <span className="small muted">{fallbackCenter ? 'Presentation only: a random walk from the first complaint on the map, clearly labelled SIMULATED.' : 'Needs at least one complaint on the map as a starting point.'}</span>
        </div>
      )}
    </section>
  );
}

export default function MapPage() {
  const { user, meta } = useAuth();
  const toast = useToast();
  const isCitizen = user.role === 'citizen';
  const [view, setView] = useState('markers');
  const [status, setStatus] = useState('open');
  const [category, setCategory] = useState('');
  const [showCommunity, setShowCommunity] = useState(isCitizen);
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(null);
  const live = useLiveTracking();
  const heat = useHeat();
  const { data } = useApi(`/complaints${qs({ location: 1, pageSize: 500, status, category })}`);
  const community = useApi(isCitizen && showCommunity ? `/complaints/community${qs({ category })}` : null);
  const items = data?.items || [];
  const others = (community.data || []).filter((c) => !c.mine);
  const center = items[0] || others[0] || null;

  const confirm = async (c) => {
    setBusy(c.code);
    try {
      const r = await api.post(`/complaints/${c.code}/confirm`, {});
      community.setData((l) => l.map((x) => (x.code === c.code ? { ...x, confirmations: r.confirmations, confirmed_by_me: true, last_confirmed_at: new Date().toISOString() } : x)));
      toast.success('Thank you', `You confirmed ${c.code} is still unresolved.`);
    } catch (x) { toast.error('Could not confirm', x.message); } finally { setBusy(null); }
  };

  return (
    <>
      <div className="page-head">
        <div><h1>Complaint map</h1><p>{isCitizen ? 'Your reports, and open reports from other citizens you can confirm.' : user.role === 'staff' ? 'Your department’s complaints with a map pin.' : 'Every complaint with a map pin.'}</p></div>
        <span className="spacer" />
        <div className="seg" role="tablist" aria-label="Map view">
          <button type="button" role="tab" aria-selected={view === 'markers'} onClick={() => setView('markers')}>Markers</button>
          <button type="button" role="tab" aria-selected={view === 'heat'} onClick={() => setView('heat')}>Heatmap</button>
        </div>
      </div>

      {view === 'markers' && (
        <>
          <div className="row wrap" style={{ marginBottom: 12 }}>
            <select className="select select-sm" style={{ width: 'auto' }} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
              <option value="open">Open only</option><option value="">All statuses</option>
              {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <select className="select select-sm" style={{ width: 'auto' }} value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category">
              <option value="">All categories</option>
              {meta?.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            {isCitizen && <label className="check"><input type="checkbox" checked={showCommunity} onChange={(e) => setShowCommunity(e.target.checked)} />Show other citizens’ open reports</label>}
            <span className="spacer" />
            <div className="legend">{meta?.categories.map((c) => <span key={c.id}><i style={{ background: catColor(c.slug) }} />{c.name}</span>)}</div>
          </div>
          <div className="map-layout">
            <div className="stack" style={{ alignContent: 'start' }}>
              <LiveLocation live={live} fallbackCenter={center && { lat: center.lat, lng: center.lng }} />
              <div className="card map-list" role="list" aria-label="Complaints on map">
                {!data && <div className="card-body stack-sm"><Skeleton h={48} /><Skeleton h={48} /></div>}
                {data && !items.length && !others.length && <Empty icon={MapPinOff} title="Nothing to show">No complaints with a map pin match these filters.</Empty>}
                {items.length > 0 && isCitizen && <div className="list-label">Your reports</div>}
                {items.map((c) => (
                  <button key={c.id} role="listitem" className={`item${selected === c.code ? ' on' : ''}`} onClick={() => setSelected(c.code)}>
                    <div className="row" style={{ gap: 8 }}>
                      <i style={{ width: 9, height: 9, borderRadius: '50%', background: catColor(c.category_slug), flex: 'none' }} aria-hidden />
                      <span className="code-pill">{c.code}</span>{c.is_demo ? <DemoBadge /> : null}<span className="spacer" /><StatusBadge status={c.status} />
                    </div>
                    <div style={{ fontWeight: 600, fontSize: 14, marginTop: 4 }}>{c.title}</div>
                    <div className="small muted">{c.address} · {ago(c.created_at)}{c.confirmations ? ` · ${c.confirmations} still broken` : ''}</div>
                    {selected === c.code && <Link to={`/app/complaints/${c.code}`} className="small" style={{ fontWeight: 600, color: 'var(--accent-ink)' }}>Open complaint →</Link>}
                  </button>
                ))}
                {isCitizen && showCommunity && others.length > 0 && <div className="list-label">Other citizens’ reports</div>}
                {isCitizen && showCommunity && others.map((c) => (
                  <div key={c.code} role="listitem" className={`item${selected === c.code ? ' on' : ''}`} onClick={() => setSelected(c.code)}>
                    <div className="row" style={{ gap: 8 }}>
                      <i style={{ width: 9, height: 9, borderRadius: '50%', border: `2px solid ${catColor(c.category_slug)}`, flex: 'none' }} aria-hidden />
                      <span className="code-pill">{c.code}</span><span className="spacer" /><StatusBadge status={c.status} />
                    </div>
                    <div style={{ fontWeight: 600, fontSize: 14, marginTop: 4 }}>{c.title}</div>
                    <div className="small muted">{c.category_name} · {c.address} · reported {ago(c.created_at)}</div>
                    <div className="row" style={{ marginTop: 6 }}>
                      <span className="small"><Users size={13} aria-hidden style={{ verticalAlign: -2 }} /> {c.confirmations} still broken{c.last_confirmed_at ? ` · last ${ago(c.last_confirmed_at)}` : ''}</span>
                      <span className="spacer" />
                      {c.confirmed_by_me ? <span className="small" style={{ color: 'var(--good)' }}>You confirmed</span>
                        : <Button size="sm" loading={busy === c.code} onClick={(e) => { e.stopPropagation(); confirm(c); }}>{c.status === 'resolved' ? 'Not fixed' : 'Still broken'}</Button>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <ComplaintMap items={items} community={isCitizen && showCommunity ? others : []} selected={selected} onSelect={setSelected} tall
              live={live.tracking ? { position: live.position, simulated: live.simulated, follow: true } : null} />
          </div>
        </>
      )}

      {view === 'heat' && (
        <div className="stack">
          <HeatPanel heat={heat} categories={meta?.categories || []} />
          <div className="map-layout">
            <div className="stack" style={{ alignContent: 'start' }}>
              <HeatLegend data={heat.data} />
              {heat.cell && (
                <section className="card card-pad stack-sm">
                  <b>{heat.cell.n} complaint{heat.cell.n > 1 ? 's' : ''} in this area · {heat.cell.level}</b>
                  {heat.cell.items ? heat.cell.items.map((x) => (
                    <Link key={x.code} to={`/app/complaints/${x.code}`} className="row small" style={{ textDecoration: 'none' }}>
                      <span className="code-pill">{x.code}</span><span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.title}</span>{x.overdue && <span className="sla sla-overdue">Overdue</span>}
                    </Link>
                  )) : <p className="small muted">Individual reports are visible to officials only.</p>}
                </section>
              )}
            </div>
            <ComplaintMap mode="heat" cells={heat.data?.cells || []} onCell={heat.setCell} tall />
          </div>
        </div>
      )}
    </>
  );
}
