import L from 'leaflet';

/**
 * Configurable Leaflet base tile layer.
 * Preferred production provider: MapTiler (VITE_MAPTILER_API_KEY).
 * Optional overrides: VITE_MAP_TILE_URL, VITE_MAP_TILE_ATTRIBUTION, VITE_MAP_TILE_MAX_ZOOM.
 * No secrets are hardcoded; keys come from env at build/runtime config.
 */
const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';

export function getMapTileConfig() {
  const maptilerKey = (import.meta.env.VITE_MAPTILER_API_KEY || '').trim();
  const customUrl = (import.meta.env.VITE_MAP_TILE_URL || '').trim();
  const customAttr = (import.meta.env.VITE_MAP_TILE_ATTRIBUTION || '').trim();
  const customMaxZoom = Number(import.meta.env.VITE_MAP_TILE_MAX_ZOOM || 0);

  if (customUrl) {
    return {
      provider: 'custom',
      url: customUrl,
      attribution: customAttr || OSM_ATTR,
      maxZoom: customMaxZoom > 0 ? customMaxZoom : 19,
      subdomains: 'abc',
      missingKey: false,
    };
  }

  if (maptilerKey) {
    return {
      provider: 'maptiler',
      url: `https://api.maptiler.com/maps/streets-v2/256/{z}/{x}/{y}.png?key=${encodeURIComponent(maptilerKey)}`,
      attribution: `${OSM_ATTR} &copy; <a href="https://www.maptiler.com/copyright/" target="_blank" rel="noopener noreferrer">MapTiler</a>`,
      maxZoom: customMaxZoom > 0 ? customMaxZoom : 20,
      subdomains: 'abc',
      missingKey: false,
    };
  }

  return {
    provider: 'none',
    url: null,
    attribution: OSM_ATTR,
    maxZoom: 19,
    subdomains: 'abc',
    missingKey: true,
    message: 'Base map tiles are not configured. Set VITE_MAPTILER_API_KEY in the frontend environment (Cloudflare Pages: Settings > Environment variables) to enable map tiles.',
  };
}

export function installBaseTileLayer(map) {
  const cfg = getMapTileConfig();
  let layer = null;
  if (cfg.url) {
    layer = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: cfg.maxZoom,
      subdomains: cfg.subdomains,
      crossOrigin: true,
    }).addTo(map);
  } else {
    const container = map.getContainer();
    if (container) container.style.background = 'linear-gradient(180deg,#eef3f8 0%,#e2e8f0 100%)';
  }
  return { cfg, layer };
}