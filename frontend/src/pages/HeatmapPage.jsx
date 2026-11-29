import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PerformanceMap } from '../components/PerformanceMap.jsx';
import { DistrictCard } from './Rankings.jsx';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { FlaskConical, Database, Search, RotateCcw, Play, X, ChevronUp, ChevronDown, MapPin, Layers } from 'lucide-react';
import { api } from '../lib/api.js';
import { useDebounced, useApi } from '../lib/hooks.js';
import { t, locale } from '../lib/i18n.jsx';
import { HeatLayer, HEAT_LEVELS } from '../lib/heatLayer.js';
import { installBaseTileLayer } from '../lib/mapTiles.js';
import { Button, Skeleton } from '../components/ui.jsx';
import './heatmap.css';

const CATEGORIES = ['Pothole', 'Road crack', 'Damaged surface', 'Waterlogging', 'Road erosion', 'Damaged shoulder', 'Other road damage'];
const SEVERITIES = ['Low', 'Medium', 'High', 'Critical'];
const STATUSES = ['Submitted', 'Assigned', 'In Progress', 'Resolved', 'Overdue'];
const SEV_WEIGHT = { Low: 0.8, Medium: 1, High: 1.4, Critical: 1.9 };
const SEV_COLOR = { Low: '#7aa35b', Medium: '#e0a321', High: '#d7301f', Critical: '#7a0f12' };
// Hotspot level from the number of complaints at a locality (fixed thresholds, shown in the legend).
const LEVEL_MIN = [['critical', 20], ['high', 10], ['moderate', 5], ['low', 1]];
const levelOf = (n) => LEVEL_MIN.find(([, min]) => n >= min)[0];
const LEVEL_COLOR = Object.fromEntries(HEAT_LEVELS);
const CLUSTER_ZOOM = 13; // below: locality hotspots; at/above: individual markers
const BLANK = { district: '', taluk: '', locality: '', category: '', severity: '', status: '', from: '', to: '' };
const esc = (s = '') => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const count = (list, key) => Object.entries(list.reduce((m, p) => { const k = p[key]; if (k) m[k] = (m[k] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);
const fmtDate = (iso) => (iso ? new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso)) : '—');

/** Locality hotspots: one per (district, locality), placed at the mean of its points. */
function hotspots(points) {
  const m = new Map();
  for (const p of points) {
    const k = `${p.district}|${p.locality || '—'}`;
    if (!m.has(k)) m.set(k, { key: k, district: p.district, taluk: p.taluk, locality: p.locality || t('Unknown locality'), lat: 0, lng: 0, items: [] });
    const h = m.get(k); h.lat += p.lat; h.lng += p.lng; h.items.push(p);
  }
  return [...m.values()].map((h) => ({ ...h, lat: h.lat / h.items.length, lng: h.lng / h.items.length, n: h.items.length, level: levelOf(h.items.length) }));
}

function hotspotPopup(h, demo) {
  const resolved = h.items.filter((p) => p.status === 'Resolved').length;
  const cats = count(h.items, 'category').map(([k, n]) => `<li>${esc(t(k))}: <b>${n}</b></li>`).join('');
  const sev = SEVERITIES.map((s) => `<span class="sev-chip" style="--c:${SEV_COLOR[s]}">${esc(t(s))} ${h.items.filter((p) => p.severity === s).length}</span>`).join('');
  return `<div class="hot-pop">
    <div class="hot-pop-k">${esc(t(h.district))}${h.taluk ? ` · ${esc(h.taluk)}` : ''}</div>
    <b class="hot-pop-t">${esc(h.locality)}</b>
    <div class="hot-pop-n"><b>${h.n}</b> ${esc(demo ? t('demo complaints') : t('complaints'))} · <span style="color:${LEVEL_COLOR[h.level]}">${esc(t(`${h.level} concentration`))}</span></div>
    <div class="hot-pop-row">${esc(t('Resolved'))}: <b>${resolved}</b> · ${esc(t('Pending'))}: <b>${h.n - resolved}</b></div>
    <ul>${cats}</ul><div class="sev-row">${sev}</div>
    <div class="hot-pop-ids">${esc(t('Examples'))}: ${h.items.slice(0, 3).map((p) => esc(p.id)).join(', ')}</div>
    ${demo ? `<div class="hot-pop-demo">${esc(t('DEMO DATA — synthetic'))}</div>` : ''}</div>`;
}

const TOUR = [
  { caption: 'Karnataka overview: concentration of road complaints across all 31 districts.', act: (c) => c.reset() },
  { caption: 'Zooming into Bengaluru Urban.', act: (c) => c.pick({ district: 'Bengaluru Urban' }) },
  { caption: 'The locality with the highest concentration in Bengaluru Urban.', act: (c) => c.focusTop('Bengaluru Urban') },
  { caption: 'Category mix here: potholes, cracks and waterlogging (see the insights panel).', act: () => {} },
  { caption: 'Moving to Mysuru.', act: (c) => c.pick({ district: 'Mysuru' }) },
  { caption: 'Compare: the top locality in Mysuru and its pattern.', act: (c) => c.focusTop('Mysuru') },
  { caption: 'Back to the state view. Use the filters to explore further.', act: (c) => c.reset() },
];

function DensityHeatmap() {
  const [source, setSource] = useState('demo');
  const [data, setData] = useState({ status: 'loading' });
  const [districtsGeo, setDistrictsGeo] = useState(null);
  const [taluksGeo, setTaluksGeo] = useState(null);
  const [f, setF] = useState(BLANK);
  const [query, setQuery] = useState('');
  const q = useDebounced(query.trim().toLowerCase(), 250);
  const [zoom, setZoom] = useState(7);
  const [inView, setInView] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(() => window.innerWidth > 960); // mobile: sheet starts collapsed
  const [tour, setTour] = useState(null); // step index or null
  const [tileCfg, setTileCfg] = useState(null);
  const el = useRef(null);
  const map = useRef(null);
  const layers = useRef({});
  const flyRef = useRef(true);

  // Data: demo dataset or live complaints (same shape); boundaries from the official KSRSAC layers.
  useEffect(() => {
    let alive = true;
    setData({ status: 'loading' });
    api.get(source === 'demo' ? '/demo/heatmap' : '/map/points')
      .then((d) => alive && setData({ status: 'ok', ...d }))
      .catch((e) => alive && setData({ status: 'error', error: e.message }));
    return () => { alive = false; };
  }, [source]);
  useEffect(() => { api.get('/geo/districts').then(setDistrictsGeo).catch(() => setDistrictsGeo(false)); }, []);
  // Taluk boundaries are loaded only once a district is selected.
  useEffect(() => { if (f.district && taluksGeo === null) api.get('/geo/taluks').then(setTaluksGeo).catch(() => setTaluksGeo(false)); }, [f.district, taluksGeo]);

  const points = data.points || [];
  const filtered = useMemo(() => points.filter((p) => (!f.district || p.district === f.district) && (!f.taluk || p.taluk === f.taluk) && (!f.locality || p.locality === f.locality)
    && (!f.category || p.category === f.category) && (!f.severity || p.severity === f.severity) && (!f.status || p.status === f.status)
    && (!f.from || p.reported >= f.from) && (!f.to || p.reported.slice(0, 10) <= f.to)), [points, f]);
  const spots = useMemo(() => hotspots(filtered), [filtered]);
  const districts = useMemo(() => [...new Set(points.map((p) => p.district).filter(Boolean))].sort(), [points]);
  const taluks = useMemo(() => [...new Set(points.filter((p) => p.district === f.district).map((p) => p.taluk).filter(Boolean))].sort(), [points, f.district]);
  const localities = useMemo(() => [...new Set(points.filter((p) => p.district === f.district && (!f.taluk || p.taluk === f.taluk)).map((p) => p.locality).filter(Boolean))].sort(), [points, f.district, f.taluk]);
  const suggestions = useMemo(() => {
    if (q.length < 2) return [];
    const out = [];
    for (const d of districts) if (d.toLowerCase().includes(q) || t(d).toLowerCase().includes(q)) out.push({ kind: 'District', label: d, sel: { district: d } });
    const seen = new Set();
    for (const p of points) {
      if (p.taluk && p.taluk.toLowerCase().includes(q) && !seen.has(`t${p.district}${p.taluk}`)) { seen.add(`t${p.district}${p.taluk}`); out.push({ kind: 'Taluk', label: `${p.taluk}, ${p.district}`, sel: { district: p.district, taluk: p.taluk } }); }
      if (p.locality && p.locality.toLowerCase().includes(q) && !seen.has(`l${p.district}${p.locality}`)) { seen.add(`l${p.district}${p.locality}`); out.push({ kind: 'Locality', label: `${p.locality}, ${p.district}`, sel: { district: p.district, taluk: p.taluk || '', locality: p.locality } }); }
    }
    return out.slice(0, 8);
  }, [q, points, districts]);

  // ---- map setup (once) ----
  useEffect(() => {
    const m = L.map(el.current, { zoomControl: true, scrollWheelZoom: true, minZoom: 6, maxZoom: 17, zoomSnap: 0.5, preferCanvas: true });
    const { cfg } = installBaseTileLayer(m);
    setTileCfg(cfg);
    m.fitBounds([[11.5, 74.0], [18.5, 78.6]]);
    layers.current.heat = new HeatLayer([], { opacity: 0.78 }).addTo(m);
    layers.current.spots = L.layerGroup().addTo(m);
    const sync = () => { setZoom(m.getZoom()); };
    m.on('zoomend moveend', sync);
    map.current = m;
    setTimeout(() => m.invalidateSize(), 50);
    return () => { m.remove(); map.current = null; };
  }, []);

  // district boundaries (click to select)
  useEffect(() => {
    const m = map.current;
    if (!m || !districtsGeo) return;
    layers.current.districts?.remove();
    layers.current.districts = L.geoJSON(districtsGeo, {
      style: (ft) => ({ color: ft.properties.name === f.district ? '#141414' : '#6b6b6b', weight: ft.properties.name === f.district ? 2.2 : 0.8, fillOpacity: ft.properties.name === f.district ? 0.02 : 0.0, fillColor: '#141414' }),
      onEachFeature: (ft, lyr) => {
        lyr.bindTooltip(`${t(ft.properties.name)}${ft.properties.derived_from_taluks ? ` (${t('outline from taluks')})` : ''}`, { sticky: true, className: 'map-tip' });
        lyr.on('click', () => pick({ district: ft.properties.name }));
      },
    }).addTo(m);
    layers.current.districts.bringToBack();
  }, [districtsGeo, f.district]); // eslint-disable-line react-hooks/exhaustive-deps

  // taluk boundaries for the selected district
  useEffect(() => {
    const m = map.current;
    layers.current.taluks?.remove();
    if (!m || !taluksGeo || !f.district) return;
    layers.current.taluks = L.geoJSON({ type: 'FeatureCollection', features: taluksGeo.features.filter((ft) => ft.properties.district === f.district) }, {
      style: (ft) => ({ color: '#141414', weight: ft.properties.name === f.taluk ? 1.8 : 0.7, dashArray: '3 4', fillOpacity: 0 }),
      onEachFeature: (ft, lyr) => { lyr.bindTooltip(ft.properties.name, { sticky: true, className: 'map-tip' }); lyr.on('click', () => pick({ district: f.district, taluk: ft.properties.name })); },
    }).addTo(m);
  }, [taluksGeo, f.district, f.taluk]); // eslint-disable-line react-hooks/exhaustive-deps

  // heat + hotspots / markers
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    layers.current.heat.setPoints(filtered.map((p) => ({ lat: p.lat, lng: p.lng, weight: SEV_WEIGHT[p.severity] || 1 })));
    const g = layers.current.spots;
    g.clearLayers();
    const demo = source === 'demo';
    if (zoom < CLUSTER_ZOOM) {
      for (const h of spots) {
        const radius = 7 + Math.min(22, Math.sqrt(h.n) * 3.2);
        L.circleMarker([h.lat, h.lng], { radius, color: '#fff', weight: 1.5, fillColor: LEVEL_COLOR[h.level], fillOpacity: 0.9 })
          .bindTooltip(`${h.locality}: ${h.n}`, { className: 'map-tip' })
          .on('click', () => {
            // Popup lives on the map (not the marker), so it stays open while the layer is rebuilt for the new selection.
            L.popup({ maxWidth: 280, className: 'hot-popup' }).setLatLng([h.lat, h.lng]).setContent(hotspotPopup(h, demo)).openOn(m);
            setF((x) => ({ ...x, district: h.district, taluk: h.taluk || '', locality: h.locality === t('Unknown locality') ? '' : h.locality }));
          })
          .addTo(g);
        if (h.n >= 5) L.marker([h.lat, h.lng], { icon: L.divIcon({ className: 'spot-count', html: `<span>${h.n}</span>`, iconSize: [28, 16] }), interactive: false }).addTo(g);
      }
    } else {
      for (const p of filtered) {
        L.circleMarker([p.lat, p.lng], { radius: 6, color: '#fff', weight: 1.2, fillColor: SEV_COLOR[p.severity] || '#555', fillOpacity: 0.95 })
          .bindPopup(`<div class="hot-pop"><b>${esc(p.id)}</b><div>${esc(t(p.category))} · ${esc(t(p.severity || '—'))}</div><div>${esc(t(p.status))} · ${esc(fmtDate(p.reported))}</div><div class="hot-pop-k">${esc(p.locality || '')}${p.taluk ? `, ${esc(p.taluk)}` : ''}</div>${demo ? `<div class="hot-pop-demo">${esc(t('DEMO DATA — representative location, not an exact site'))}</div>` : ''}</div>`, { className: 'hot-popup' })
          .addTo(g);
      }
    }
    const b = m.getBounds();
    setInView(filtered.filter((p) => b.contains([p.lat, p.lng])).length);
  }, [filtered, spots, zoom, source]);

  // Move the map when the geographic selection changes (district -> taluk -> locality).
  useEffect(() => {
    const m = map.current;
    if (!m || !flyRef.current) return;
    if (f.locality) {
      const h = spots.find((s) => s.locality === f.locality && s.district === f.district);
      if (h) m.flyTo([h.lat, h.lng], 14, { duration: 1.1 });
    } else if (f.taluk && taluksGeo) {
      const ft = taluksGeo.features.find((x) => x.properties.district === f.district && x.properties.name === f.taluk);
      if (ft) { const [w, s, e, n] = ft.properties.bbox; m.flyToBounds([[s, w], [n, e]], { duration: 1.1, padding: [30, 30] }); }
    } else if (f.district && districtsGeo) {
      const ft = districtsGeo.features.find((x) => x.properties.name === f.district);
      if (ft) { const [w, s, e, n] = ft.properties.bbox; m.flyToBounds([[s, w], [n, e]], { duration: 1.2, padding: [20, 20] }); }
    } else m.flyToBounds([[11.5, 74.0], [18.5, 78.6]], { duration: 1.0 });
  }, [f.district, f.taluk, f.locality, districtsGeo, taluksGeo]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (sel) => { setF((x) => ({ ...x, taluk: '', locality: '', ...sel })); setQuery(''); };
  const reset = () => { setF(BLANK); setQuery(''); map.current?.closePopup(); };

  // ---- guided demonstration (read-only; never touches real records) ----
  const tourCtl = {
    reset,
    pick,
    focusTop: (district) => {
      const top = hotspots(points.filter((p) => p.district === district)).sort((a, b) => b.n - a.n)[0];
      if (!top) return;
      setF((x) => ({ ...BLANK, district, taluk: top.taluk || '', locality: top.locality }));
      setTimeout(() => { if (!map.current) return; L.popup({ className: 'hot-popup', maxWidth: 280 }).setLatLng([top.lat, top.lng]).setContent(hotspotPopup(top, true)).openOn(map.current); }, 1300);
    },
  };
  useEffect(() => {
    if (tour === null) return undefined;
    TOUR[tour].act(tourCtl);
    const id = setTimeout(() => setTour((s) => (s === null ? null : s + 1 < TOUR.length ? s + 1 : null)), tour === 0 ? 3500 : 4800);
    return () => clearTimeout(id);
  }, [tour]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (tour !== null) { setSource('demo'); setSheetOpen(true); } }, [tour]);

  // ---- insights for the current selection ----
  const resolved = filtered.filter((p) => p.status === 'Resolved').length;
  const cats = count(filtered, 'category');
  const top = [...spots].sort((a, b) => b.n - a.n).slice(0, 6);
  const demo = source === 'demo';
  const scope = f.locality || f.taluk || (f.district ? t(f.district) : t('Karnataka'));
  const active = Object.values(f).some(Boolean);

  return (
    <div className="heat-page">
      <div className="page-head">
        <div><h1>{t('Karnataka road issue heatmap')}</h1><p>{t('Where road complaints are concentrated, from the state down to each locality.')}</p></div>
        <span className="spacer" />
        <div className="seg" role="radiogroup" aria-label={t('Data source')}>
          <button type="button" role="radio" aria-checked={demo} onClick={() => setSource('demo')}><FlaskConical size={14} aria-hidden /> {t('Demo data')}</button>
          <button type="button" role="radio" aria-checked={!demo} onClick={() => { setTour(null); setSource('live'); }}><Database size={14} aria-hidden /> {t('Live complaints')}</button>
        </div>
        {demo && <Button variant="primary" icon={tour === null ? Play : X} onClick={() => setTour(tour === null ? 0 : null)}>{tour === null ? t('Explore demo') : t('Exit demo')}</Button>}
      </div>

      {demo ? (
        <div className="demo-label" role="note"><FlaskConical size={16} aria-hidden /><b>{t('DEMO DATA — SYNTHETIC RECORDS FOR PRODUCT DEMONSTRATION')}</b>
          <span className="small">{t('Real district and locality names (KSRSAC, Survey of India, OpenStreetMap); complaint events are synthetic. Points are representative, not exact damage sites.')}</span></div>
      ) : (
        <div className="notice info"><Database aria-hidden /><span>{t('Live data: real complaints with a map pin submitted in this application.')}{data.status === 'ok' && !points.length ? ` ${t('No located complaints yet.')}` : ''}</span></div>
      )}

      <section className="card card-pad heat-filters">
        <div className="search-box">
          <Search size={16} aria-hidden />
          <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Search district, taluk or locality')} aria-label={t('Search district, taluk or locality')} />
          {suggestions.length > 0 && (
            <ul className="suggest" role="listbox">
              {suggestions.map((s) => <li key={s.kind + s.label}><button type="button" onClick={() => pick(s.sel)}><MapPin size={14} aria-hidden /> {s.label} <span className="muted small">{t(s.kind)}</span></button></li>)}
            </ul>
          )}
        </div>
        <select className="select select-sm" value={f.district} onChange={(e) => pick({ district: e.target.value })} aria-label={t('District')}>
          <option value="">{t('All districts')}</option>{districts.map((d) => <option key={d} value={d}>{t(d)}</option>)}
        </select>
        <select className="select select-sm" value={f.taluk} disabled={!f.district} onChange={(e) => pick({ district: f.district, taluk: e.target.value })} aria-label={t('Taluk')}>
          <option value="">{f.district ? t('All taluks') : t('Choose a district first')}</option>{taluks.map((x) => <option key={x}>{x}</option>)}
        </select>
        <select className="select select-sm" value={f.locality} disabled={!f.district} onChange={(e) => pick({ district: f.district, taluk: f.taluk, locality: e.target.value })} aria-label={t('Locality')}>
          <option value="">{f.district ? t('All localities') : t('Choose a district first')}</option>{localities.map((x) => <option key={x}>{x}</option>)}
        </select>
        <select className="select select-sm" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} aria-label={t('Category')}>
          <option value="">{t('All categories')}</option>{CATEGORIES.map((c) => <option key={c} value={c}>{t(c)}</option>)}
        </select>
        <select className="select select-sm" value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })} aria-label={t('Severity')}>
          <option value="">{t('Any severity')}</option>{SEVERITIES.map((c) => <option key={c} value={c}>{t(c)}</option>)}
        </select>
        <select className="select select-sm" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label={t('Status')}>
          <option value="">{t('Any status')}</option>{STATUSES.map((c) => <option key={c} value={c}>{t(c)}</option>)}
        </select>
        <label className="small row">{t('From')} <input className="input input-sm" type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label className="small row">{t('To')} <input className="input input-sm" type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        <Button size="sm" variant="ghost" icon={RotateCcw} onClick={reset} disabled={!active}>{t('Reset filters')}</Button>
      </section>

      <div className="heat-layout">
        <div className="heat-map-wrap">
          <div ref={el} className="heat-map" role="application" aria-label={t('Karnataka road complaint heatmap')} />
          {data.status === 'loading' && <div className="map-overlay"><Skeleton h={18} w={160} /></div>}
          {data.status === 'error' && <div className="map-overlay notice">{data.error}</div>}
          {data.status === 'ok' && !filtered.length && <div className="map-overlay notice info">{t('No complaints match these filters.')} <Button size="sm" variant="ghost" onClick={reset}>{t('Reset filters')}</Button></div>}
          {tileCfg?.missingKey && (
            <div className="map-tile-notice" role="status">
              <strong>Map tiles unavailable</strong>
              <span>{tileCfg.message}</span>
            </div>
          )}
          <div className="map-legend">
            <b className="small"><Layers size={13} aria-hidden /> {t('Complaint concentration')}</b>
            <div className="legend-row">{HEAT_LEVELS.map(([k, c]) => <span key={k}><i style={{ background: c }} />{t(`${k[0].toUpperCase()}${k.slice(1)}`)}</span>)}</div>
            <div className="small muted">{zoom < CLUSTER_ZOOM ? t('Circles: localities (1�?"4 low, 5�?"9 moderate, 10�?"19 high, 20+ critical). Zoom in for individual complaints.') : t('Dots: individual complaints, coloured by severity.')}</div>
            <div className="small"><b>{inView}</b> {t('records in the current view')} A� {filtered.length} {t('match the filters')}</div>
          </div>
          {tour !== null && (
            <div className="tour-card" role="status" aria-live="polite">
              <div className="small muted">{t('Guided demo')} · {tour + 1} / {TOUR.length}</div>
              <p>{t(TOUR[tour].caption)}</p>
              <div className="row">
                <Button size="sm" onClick={() => setTour(tour + 1 < TOUR.length ? tour + 1 : null)}>{t('Next')}</Button>
                <Button size="sm" variant="ghost" icon={X} onClick={() => setTour(null)}>{t('Exit demo')}</Button>
              </div>
              <div className="tour-progress"><i style={{ width: `${((tour + 1) / TOUR.length) * 100}%` }} /></div>
            </div>
          )}
        </div>

        <aside className={`insights${sheetOpen ? ' open' : ''}`} aria-label={t('Insights')}>
          <button type="button" className="sheet-handle" onClick={() => setSheetOpen(!sheetOpen)} aria-expanded={sheetOpen}>
            <span>{t('Insights')} · {scope}</span>{sheetOpen ? <ChevronDown size={16} aria-hidden /> : <ChevronUp size={16} aria-hidden />}
          </button>
          <div className="insights-body">
            <div className="eyebrow">{scope}</div>
            <div className="kpis">
              <div><b>{filtered.length}</b><span>{t('Total complaints')}</span></div>
              <div><b style={{ color: SEV_COLOR.Critical }}>{filtered.filter((p) => p.severity === 'Critical').length}</b><span>{t('Critical')}</span></div>
              <div><b style={{ color: SEV_COLOR.High }}>{filtered.filter((p) => p.severity === 'High').length}</b><span>{t('High severity')}</span></div>
              <div><b style={{ color: 'var(--good)' }}>{resolved}</b><span>{t('Resolved')}</span></div>
              <div><b>{filtered.length - resolved}</b><span>{t('Pending')}</span></div>
              <div><b className="small-kpi">{cats[0] ? t(cats[0][0]) : '—'}</b><span>{t('Most common issue')}</span></div>
            </div>
            <div className="stack-sm">
              <b className="small">{t('Issue categories')}</b>
              {cats.map(([k, n]) => (
                <div key={k} className="mini-bar"><span>{t(k)}</span><i style={{ width: `${(n / (cats[0]?.[1] || 1)) * 100}%` }} /><b>{n}</b></div>
              ))}
            </div>
            <div className="stack-sm">
              <b className="small">{t('Severity')}</b>
              <div className="sev-stack">{SEVERITIES.map((s) => { const n = filtered.filter((p) => p.severity === s).length; return n ? <i key={s} title={`${t(s)}: ${n}`} style={{ flex: n, background: SEV_COLOR[s] }} /> : null; })}</div>
              <div className="row wrap small" style={{ gap: 8 }}>{SEVERITIES.map((s) => <span key={s} className="row" style={{ gap: 4 }}><i className="dot" style={{ background: SEV_COLOR[s] }} />{t(s)} {filtered.filter((p) => p.severity === s).length}</span>)}</div>
            </div>
            <div className="stack-sm">
              <b className="small">{t('Top affected localities')}</b>
              {top.length ? top.map((h) => (
                <button type="button" key={h.key} className="loc-row" onClick={() => setF((x) => ({ ...x, district: h.district, taluk: h.taluk || '', locality: h.locality }))}>
                  <i className="dot" style={{ background: LEVEL_COLOR[h.level] }} /><span>{h.locality}<span className="muted small"> · {t(h.district)}</span></span><b>{h.n}</b>
                </button>
              )) : <span className="small muted">{t('No data for this selection.')}</span>}
            </div>
            {demo && data.metadata && <p className="small muted">{t('Dataset')}: {data.metadata.records} {t('synthetic records')}, {data.metadata.districts} {t('districts')}, {data.metadata.localities} {t('localities')} · v{data.metadata.version} · {t('as of')} {fmtDate(data.metadata.as_of)}</p>}
          </div>
        </aside>
      </div>
    </div>
  );
}

/** District performance as its own layer (its colours never mix with the complaint-density heat colours). */
function PerformanceLayer({ initial }) {
  const { data } = useApi('/public/districts/ranking', { interval: 60000 });
  const [geo, setGeo] = useState(null);
  const [state, setState] = useState('');
  const [sel, setSel] = useState(initial || null);
  useEffect(() => { api.get('/public/geo/districts').then(setGeo).catch(() => setGeo(false)); }, []);
  const list = useMemo(() => (data ? data.districts.filter((d) => !state || d.state === state) : []), [data, state]);
  const d = data?.districts.find((x) => x.district_name === sel);
  if (!data || geo === null) return <Skeleton h={420} />;
  return (
    <div className="stack">
      {data.synthetic && <div className="demo-label" role="note"><FlaskConical size={16} aria-hidden /><b>{t('DEMO DATA — SIMULATED RESULTS — NOT OFFICIAL GOVERNMENT STATISTICS')}</b></div>}
      <div className="row wrap" style={{ gap: 8 }}>
        <select className="select select-sm" style={{ maxWidth: 240 }} value={state} onChange={(e) => { setState(e.target.value); setSel(null); }} aria-label={t('State')}>
          <option value="">{t('All states')}</option>{data.states.map((s) => <option key={s.state} value={s.state}>{t(s.state)}</option>)}
        </select>
        <select className="select select-sm" style={{ maxWidth: 260 }} value={sel || ''} onChange={(e) => setSel(e.target.value || null)} aria-label={t('District')}>
          <option value="">{t('All districts')}</option>{list.map((x) => <option key={x.district_name} value={x.district_name}>{t(x.district_name)}</option>)}
        </select>
      </div>
      <div className="rank-layout">
        <PerformanceMap districts={list} geo={geo || null} selected={sel} onSelect={setSel} height={520} />
        <div className="stack">
          {d ? <DistrictCard d={d} data={data} actions={<Link className="btn btn-sm" to={`/app/rankings?district=${encodeURIComponent(d.district_name)}`}><Layers aria-hidden />{t('Show in the leaderboard')}</Link>} />
            : <p className="small muted">{t('Select a district on the map or in the leaderboard to see its performance card.')}</p>}
        </div>
      </div>
    </div>
  );
}

export default function HeatmapPage() {
  const [params, setParams] = useSearchParams();
  const layer = params.get('layer') === 'performance' ? 'performance' : 'density';
  const setLayer = (l) => { const n = new URLSearchParams(params); if (l === 'performance') n.set('layer', l); else { n.delete('layer'); n.delete('district'); } setParams(n, { replace: true }); };
  return (
    <>
      <div className="row wrap layer-switch" style={{ gap: 8, marginBottom: 12 }}>
        <span className="small muted">{t('Map layer')}</span>
        <div className="seg" role="radiogroup" aria-label={t('Map layer')}>
          <button type="button" role="radio" aria-checked={layer === 'density'} onClick={() => setLayer('density')}>{t('Complaint density')}</button>
          <button type="button" role="radio" aria-checked={layer === 'performance'} onClick={() => setLayer('performance')}>{t('District performance')}</button>
        </div>
      </div>
      {layer === 'performance' ? <PerformanceLayer initial={params.get('district')} /> : <DensityHeatmap />}
    </>
  );
}
