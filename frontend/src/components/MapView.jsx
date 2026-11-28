import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { catColor } from '../lib/format.js';

const DEFAULT_CENTER = [12.9716, 77.5946]; // Bengaluru; shortcut: make configurable per city deployment
const TILE = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

function useLeaflet(ref, { center, zoom = 12 }) {
  const map = useRef(null);
  useEffect(() => {
    map.current = L.map(ref.current, { zoomControl: true, scrollWheelZoom: false }).setView(center || DEFAULT_CENTER, zoom);
    L.tileLayer(TILE, { attribution: ATTR, maxZoom: 19 }).addTo(map.current);
    map.current.on('focus', () => map.current.scrollWheelZoom.enable());
    map.current.on('blur', () => map.current.scrollWheelZoom.disable());
    return () => { map.current.remove(); map.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return map;
}

/** Click (or drag the pin) to choose a location. value: {lat,lng} | null */
export function LocationPicker({ value, onChange }) {
  const el = useRef(null);
  const map = useLeaflet(el, { center: value ? [value.lat, value.lng] : null, zoom: value ? 16 : 12 });
  const marker = useRef(null);
  const cb = useRef(onChange);
  cb.current = onChange;
  useEffect(() => {
    map.current.on('click', (e) => cb.current({ lat: +e.latlng.lat.toFixed(6), lng: +e.latlng.lng.toFixed(6) }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const m = map.current;
    if (!value) { marker.current?.remove(); marker.current = null; return; }
    if (!marker.current) {
      marker.current = L.circleMarker([value.lat, value.lng], { radius: 9, color: '#fff', weight: 3, fillColor: '#d9481c', fillOpacity: 1 }).addTo(m);
    } else marker.current.setLatLng([value.lat, value.lng]);
    if (!m.getBounds().pad(-0.2).contains([value.lat, value.lng])) m.setView([value.lat, value.lng], Math.max(m.getZoom(), 15));
  }, [value?.lat, value?.lng]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div ref={el} className="map" role="application" aria-label="Map: click to place the issue location" />;
}

/** Read-only map of complaints; category-colored markers; selection sync with a list. */
export function ComplaintMap({ items, selected, onSelect, tall, single }) {
  const el = useRef(null);
  const map = useLeaflet(el, { center: single ? [items[0].lat, items[0].lng] : null, zoom: single ? 16 : 12 });
  const layer = useRef(null);
  const markers = useRef(new Map());
  const cb = useRef(onSelect);
  cb.current = onSelect;

  useEffect(() => {
    const m = map.current;
    layer.current?.remove();
    markers.current.clear();
    layer.current = L.layerGroup().addTo(m);
    for (const c of items) {
      if (c.lat === null || c.lng === null) continue;
      const mk = L.circleMarker([c.lat, c.lng], { radius: 8, color: '#fff', weight: 2, fillColor: catColor(c.category_slug), fillOpacity: 0.95 })
        .bindPopup(single ? `<b>${escape(c.title)}</b>` : `<div style="min-width:180px"><div style="font-family:var(--font-mono);font-size:11.5px;color:#75777e">${c.code}</div><b>${escape(c.title)}</b><div style="color:#75777e;margin-top:2px">${escape(c.category_name)} · ${c.status.replace('_', ' ')}</div><a href="/app/complaints/${c.code}" data-code="${c.code}" style="display:inline-block;margin-top:6px;font-weight:600;color:#ad3610">Open complaint →</a></div>`);
      mk.on('click', () => cb.current?.(c.code));
      mk.addTo(layer.current);
      markers.current.set(c.code, mk);
    }
    const pts = items.filter((c) => c.lat !== null).map((c) => [c.lat, c.lng]);
    if (pts.length > 1 && !single) m.fitBounds(pts, { padding: [40, 40], maxZoom: 15 });
    else if (pts.length === 1) m.setView(pts[0], single ? 16 : 15);
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const mk = selected && markers.current.get(selected);
    if (mk) { map.current.setView(mk.getLatLng(), Math.max(map.current.getZoom(), 15), { animate: true }); mk.openPopup(); }
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={el} className={`map${tall ? ' tall' : ''}`} style={single ? { height: 220 } : undefined} aria-label="Map of complaint locations" />;
}

const escape = (s = '') => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
