// Canvas heatmap layer for Leaflet (same technique as simpleheat/leaflet.heat): each point stamps a blurred circle into an
// alpha buffer, then alpha is mapped through a 4-stop palette (low -> moderate -> high -> critical concentration).
import L from 'leaflet';

export const HEAT_LEVELS = [
  ['low', '#f2c230'], ['moderate', '#ef8a1f'], ['high', '#d7301f'], ['critical', '#7a0f12'],
];

function palette() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 1;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 256, 0);
  g.addColorStop(0.15, HEAT_LEVELS[0][1]); g.addColorStop(0.45, HEAT_LEVELS[1][1]); g.addColorStop(0.75, HEAT_LEVELS[2][1]); g.addColorStop(1, HEAT_LEVELS[3][1]);
  ctx.fillStyle = g; ctx.fillRect(0, 0, 256, 1);
  return ctx.getImageData(0, 0, 256, 1).data;
}

function stamp(r, blur) {
  const c = document.createElement('canvas');
  const s = (r + blur) * 2;
  c.width = c.height = s;
  const ctx = c.getContext('2d');
  ctx.shadowOffsetX = ctx.shadowOffsetY = s * 2; // draw the circle off-canvas; only its blurred shadow lands inside
  ctx.shadowBlur = blur; ctx.shadowColor = 'black';
  ctx.beginPath(); ctx.arc(-s * 1.5, -s * 1.5, r, 0, Math.PI * 2); ctx.closePath(); ctx.fill();
  return c;
}

export const HeatLayer = L.Layer.extend({
  options: { pane: 'overlayPane', opacity: 0.75 },
  initialize(points = [], options) { this._pts = points; L.setOptions(this, options); },
  setPoints(points) { this._pts = points; if (this._map) this._draw(); return this; },
  onAdd(map) {
    this._map = map;
    this._canvas = L.DomUtil.create('canvas', 'heat-canvas leaflet-zoom-hide');
    this._canvas.style.opacity = this.options.opacity;
    this._canvas.style.pointerEvents = 'none';
    map.getPane(this.options.pane).appendChild(this._canvas);
    this._pal = this._pal || palette();
    map.on('moveend zoomend resize', this._reset, this);
    this._reset();
  },
  onRemove(map) { map.off('moveend zoomend resize', this._reset, this); this._canvas.remove(); },
  _reset() {
    const size = this._map.getSize();
    L.DomUtil.setPosition(this._canvas, this._map.containerPointToLayerPoint([0, 0]));
    this._canvas.width = size.x; this._canvas.height = size.y;
    this._draw();
  },
  _draw() {
    const c = this._canvas, ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, c.width, c.height);
    if (!this._pts.length || !c.width || !c.height) return;
    const z = this._map.getZoom();
    const r = Math.round(Math.max(8, Math.min(34, 6 + (z - 6) * 3.2))), blur = Math.round(r * 0.9);
    const s = stamp(r, blur), half = r + blur;
    // Intensity per point: lower when zoomed out (more overlap), so concentration reads as relative density.
    const alpha = Math.min(1, 0.06 + (z - 6) * 0.035);
    for (const p of this._pts) {
      const pt = this._map.latLngToContainerPoint([p.lat, p.lng]);
      if (pt.x < -half || pt.y < -half || pt.x > c.width + half || pt.y > c.height + half) continue;
      ctx.globalAlpha = Math.min(1, alpha * (p.weight || 1));
      ctx.drawImage(s, pt.x - half, pt.y - half);
    }
    const img = ctx.getImageData(0, 0, c.width, c.height), d = img.data, pal = this._pal;
    for (let i = 3; i < d.length; i += 4) {
      const a = d[i];
      if (!a) continue;
      const j = a * 4;
      d[i - 3] = pal[j]; d[i - 2] = pal[j + 1]; d[i - 1] = pal[j + 2];
      d[i] = Math.min(255, 60 + a); // keep faint areas visible but light
    }
    ctx.putImageData(img, 0, 0);
  },
});
