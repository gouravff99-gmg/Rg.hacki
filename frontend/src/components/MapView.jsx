import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { catColor } from '../lib/format.js';
import { installBaseTileLayer } from '../lib/mapTiles.js';

export const HEAT_COLORS = { low: '#f2c230', moderate: '#ef8a1f', high: '#d7301f' };

function MapTileNotice({ cfg }) {
  if (!cfg?.missingKey) return null;
  return (
    <div className="map-tile-notice" role="status">
      <strong>Map tiles unavailable</strong>
      <span>{cfg.message}</span>
    </div>
  );
}

// No default city: the map starts at world view and moves only to real coordinates (GPS, a pin, or complaint data).
function useLeaflet(ref) {
  const map = useRef(null);
  const [tileCfg, setTileCfg] = useState(null);
  useEffect(() => {
    map.current = L.map(ref.current, { zoomControl: true, scrollWheelZoom: false, worldCopyJump: true }).fitWorld();
    const { cfg } = installBaseTileLayer(map.current);
    setTileCfg(cfg);
    map.current.on('focus', () => map.current.scrollWheelZoom.enable());
    map.current.on('blur', () => map.current.scrollWheelZoom.disable());
    return () => { map.current.remove(); map.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return { map, tileCfg };
}

const pinIcon = L.divIcon({ className: 'pin-icon', html: '<span></span>', iconSize: [26, 26], iconAnchor: [13, 26] });
const gpsIcon = (simulated) => L.divIcon({ className: `gps-icon${simulated ? ' simulated' : ''}`, html: '<span></span>', iconSize: [18, 18], iconAnchor: [9, 9] });

/** Current-position marker with accuracy circle. Returns a function to update it. */
function useGpsMarker(map, position, { simulated = false, follow = false, label } = {}) {
  const marker = useRef(null);
  const circle = useRef(null);
  useEffect(() => {
    const m = map.current;
    if (!position) { marker.current?.remove(); circle.current?.remove(); marker.current = circle.current = null; return; }
    const ll = [position.lat, position.lng];
    if (!marker.current) {
      marker.current = L.marker(ll, { icon: gpsIcon(simulated), keyboard: false, interactive: !!label, zIndexOffset: 500 }).addTo(m);
      if (label) marker.current.bindTooltip(label);
    } else marker.current.setLatLng(ll);
    if (position.accuracy) {
      if (!circle.current) circle.current = L.circle(ll, { radius: position.accuracy, color: '#2a78d6', weight: 1, fillOpacity: 0.12 }).addTo(m);
      else circle.current.setLatLng(ll).setRadius(position.accuracy);
    } else { circle.current?.remove(); circle.current = null; }
    if (follow) m.setView(ll, Math.max(m.getZoom(), 16), { animate: true });
  }, [position?.lat, position?.lng, position?.accuracy, simulated]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { marker.current?.remove(); circle.current?.remove(); }, []);
}

/**
 * Complaint location picker. `gps` is the device position (blue dot); `value` is the complaint pin (orange), which
 * the citizen can move by clicking or dragging. value.source is 'gps' or 'manual'.
 */
export function LocationPicker({ value, onChange, gps }) {
  const el = useRef(null);
  const { map, tileCfg } = useLeaflet(el);
  const pin = useRef(null);
  const cb = useRef(onChange);
  cb.current = onChange;
  useGpsMarker(map, gps, { label: 'Your current GPS position' });
  useEffect(() => {
    if (!map.current) return;
    map.current.on('click', (e) => cb.current({ lat: +e.latlng.lat.toFixed(6), lng: +e.latlng.lng.toFixed(6), source: 'manual' }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!value) { pin.current?.remove(); pin.current = null; return; }
    if (!pin.current) {
      pin.current = L.marker([value.lat, value.lng], { icon: pinIcon, draggable: true, title: 'Complaint location (drag to adjust)' }).addTo(m);
      pin.current.on('dragend', () => { const p = pin.current.getLatLng(); cb.current({ lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6), source: 'manual' }); });
    } else pin.current.setLatLng([value.lat, value.lng]);
    if (!m.getBounds().pad(-0.2).contains([value.lat, value.lng]) || m.getZoom() < 13) m.setView([value.lat, value.lng], Math.max(m.getZoom(), 17));
  }, [value?.lat, value?.lng]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="map-shell">
      <div ref={el} className="map" role="application" aria-label="Map: click or drag the orange pin to set the complaint location" />
      <MapTileNotice cfg={tileCfg} />
    </div>
  );
}

const esc = (s = '') => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

/**
 * Read-only civic map: category-coloured complaint markers (own/scoped), optional community markers (hollow),
 * heatmap grid cells, and an optional live-location marker.
 */
export function ComplaintMap({ items = [], community = [], selected, onSelect, tall, single, mode = 'markers', cells = [], onCell, live, height, districtLayer = [] }) {
  const el = useRef(null);
  const { map, tileCfg } = useLeaflet(el);
  const layer = useRef(null);
  const markers = useRef(new Map());
  const cb = useRef({ onSelect, onCell });
  cb.current = { onSelect, onCell };
  useGpsMarker(map, live?.position, { simulated: live?.simulated, follow: live?.follow, label: live?.simulated ? 'SIMULATED position' : 'Your live GPS position' });

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    layer.current?.remove();
    markers.current.clear();
    layer.current = L.layerGroup().addTo(m);
    const bounds = [];
    if (mode === 'heat') {
      for (const c of cells) {
        const r = L.rectangle([[c.south, c.west], [c.north, c.east]], { color: HEAT_COLORS[c.level], weight: 1, fillColor: HEAT_COLORS[c.level], fillOpacity: c.level === 'high' ? 0.6 : c.level === 'moderate' ? 0.5 : 0.4 })
          .bindTooltip(`${c.n} complaint${c.n > 1 ? 's' : ''} A� ${c.level} concentration`);
        r.on('click', () => cb.current.onCell?.(c));
        r.addTo(layer.current);
        bounds.push([c.south, c.west], [c.north, c.east]);
      }
      for (const d of districtLayer) {
        L.circleMarker([d.lat, d.lng], { radius: 10 + Math.min(20, Math.sqrt(d.total) * 4), color: '#17181b', weight: 2, fillColor: '#fff', fillOpacity: 0.85, dashArray: '4 3' })
          .bindPopup(`<b>${esc(d.name)}</b><div style="margin-top:4px">${d.total} complaint${d.total > 1 ? 's' : ''} A� ${d.resolved} resolved A� ${d.pending} pending A� ${d.overdue} overdue</div><div>SLA met: ${d.sla_met_pct === null ? 'no resolved complaints yet' : `${d.sla_met_pct}% of resolved`}</div>`)
          .bindTooltip(`${esc(d.name)}: ${d.total}`, { permanent: true, direction: 'center', className: 'district-label' })
          .addTo(layer.current);
        bounds.push([d.lat, d.lng]);
      }
    } else {
      const add = (c, hollow) => {
        if (c.lat === null || c.lng === null) return;
        const color = catColor(c.category_slug);
        const mk = L.circleMarker([c.lat, c.lng], hollow
          ? { radius: 7, color, weight: 3, fillColor: '#fff', fillOpacity: 0.9 }
          : { radius: 8, color: '#fff', weight: 2, fillColor: color, fillOpacity: 0.95 })
          .bindPopup(single ? `<b>${esc(c.title)}</b>` : `<div style="min-width:180px"><div style="font-family:var(--font-mono);font-size:11.5px;color:#75777e">${esc(c.code)}${hollow ? ' A� community report' : ''}</div><b>${esc(c.title)}</b><div style="color:#75777e;margin-top:2px">${esc(c.category_name)} A� ${esc(c.status.replace('_', ' '))}${c.confirmations ? ` A� ${c.confirmations} still broken` : ''}</div>${hollow ? '' : `<a href="/app/complaints/${esc(c.code)}" style="display:inline-block;margin-top:6px;font-weight:600;color:#ad3610">Open complaint �+'</a>`}</div>`);
        mk.on('click', () => cb.current.onSelect?.(c.code));
        mk.addTo(layer.current);
        markers.current.set(c.code, mk);
        bounds.push([c.lat, c.lng]);
      };
      items.forEach((c) => add(c, false));
      community.filter((c) => !markers.current.has(c.code)).forEach((c) => add(c, true));
    }
    if (bounds.length > 1 && !single) m.fitBounds(bounds, { padding: [40, 40], maxZoom: 16 });
    else if (bounds.length === 1) m.setView(bounds[0], single ? 17 : 15);
  }, [items, community, cells, mode, districtLayer]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const mk = selected && markers.current.get(selected);
    if (mk && map.current) { map.current.setView(mk.getLatLng(), Math.max(map.current.getZoom(), 15), { animate: true }); mk.openPopup(); }
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="map-shell">
      <div ref={el} className={`map${tall ? ' tall' : ''}`} style={height ? { height } : single ? { height: 220 } : undefined} aria-label="Map of complaint locations" />
      <MapTileNotice cfg={tileCfg} />
    </div>
  );
}

/** Map zoom → heat grid cell size in metres (finer when zoomed in). */
export const cellForZoom = (z) => (z >= 16 ? 150 : z >= 14 ? 300 : z >= 12 ? 1000 : z >= 10 ? 3000 : 10000);
