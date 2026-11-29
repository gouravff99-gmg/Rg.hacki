import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { t } from '../lib/i18n.jsx';
import { bandStyle, BAND_STYLE, NO_DATA } from '../lib/performance.js';
import { installBaseTileLayer } from '../lib/mapTiles.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const tip = (d) => `<b>${esc(d.district_name)}</b>, ${esc(d.state)}<br>${d.rank ? `#${d.rank} A� ${d.score}` : t('Insufficient data')}`;

/**
 * District performance map: Karnataka districts as official boundaries coloured by band, other districts as points.
 * Selection is controlled by the parent so the map and the leaderboard stay in sync.
 */
export function PerformanceMap({ districts, geo, selected, onSelect, height = 440 }) {
  const el = useRef(null), map = useRef(null), layer = useRef(null), shapes = useRef(new Map()), select = useRef(onSelect);
  const [tileCfg, setTileCfg] = useState(null);
  select.current = onSelect;

  useEffect(() => {
    map.current = L.map(el.current, { zoomControl: true, scrollWheelZoom: false, attributionControl: true }).setView([15.3, 76.3], 6);
    const { cfg } = installBaseTileLayer(map.current);
    setTileCfg(cfg);
    layer.current = L.layerGroup().addTo(map.current);
    return () => { map.current.remove(); map.current = null; };
  }, []);

  // (Re)draw whenever the visible districts change (state filter, data refresh).
  useEffect(() => {
    if (!map.current) return;
    layer.current.clearLayers();
    shapes.current = new Map();
    const byName = new Map(districts.map((d) => [d.district_name, d]));
    const drawn = new Set();
    for (const f of geo?.features || []) {
      const d = byName.get(f.properties.name);
      if (!d) continue;
      const s = L.geoJSON(f, { style: { color: '#ffffff', weight: 1, fillColor: bandStyle(d.band).color, fillOpacity: 0.72 } })
        .bindTooltip(tip(d), { sticky: true }).on('click', () => select.current(d.district_name));
      s.addTo(layer.current); shapes.current.set(d.district_name, s); drawn.add(d.district_name);
    }
    for (const d of districts) if (!drawn.has(d.district_name) && d.centroid) {
      const m = L.circleMarker(d.centroid, { radius: 10, color: '#ffffff', weight: 2, fillColor: bandStyle(d.band).color, fillOpacity: 0.9 })
        .bindTooltip(tip(d)).on('click', () => select.current(d.district_name));
      m.addTo(layer.current); shapes.current.set(d.district_name, m);
    }
    const pts = districts.filter((d) => d.centroid).map((d) => d.centroid);
    if (shapes.current.size) {
      const b = L.featureGroup([...shapes.current.values()]).getBounds();
      if (b.isValid()) map.current.fitBounds(b, { padding: [16, 16], maxZoom: pts.length === 1 ? 9 : 8 });
    }
  }, [districts, geo]);

  // Highlight + fly to the selected district.
  useEffect(() => {
    for (const [name, s] of shapes.current) {
      const on = name === selected;
      s.setStyle({ color: on ? '#0f1b33' : '#ffffff', weight: on ? 3 : s instanceof L.CircleMarker ? 2 : 1 });
      if (on) {
        s.bringToFront?.();
        const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        if (s.getBounds) map.current[reduce ? 'fitBounds' : 'flyToBounds'](s.getBounds(), { padding: [40, 40], maxZoom: 9, duration: 0.6 });
        else map.current[reduce ? 'setView' : 'flyTo'](s.getLatLng(), 8, { duration: 0.6 });
      }
    }
  }, [selected, districts, geo]);

  return (
    <div className="perf-map">
      <div style={{ position: 'relative' }}>
        <div ref={el} style={{ height }} role="region" aria-label={t('District performance map')} />
        {tileCfg?.missingKey && (
          <div className="map-tile-notice" role="status">
            <strong>Map tiles unavailable</strong>
            <span>{tileCfg.message}</span>
          </div>
        )}
      </div>
      <ul className="perf-legend" aria-label={t('Legend')}>
        {[...Object.values(BAND_STYLE), NO_DATA].map((b) => <li key={b.label}><i style={{ background: b.color }} aria-hidden />{t(b.label)}</li>)}
      </ul>
      <p className="small muted" style={{ margin: 0 }}>{t('Karnataka districts are drawn with their official boundaries (KSRSAC). Districts in other states are shown as points.')}</p>
    </div>
  );
}
