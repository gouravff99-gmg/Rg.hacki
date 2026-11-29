// The single synthetic Karnataka demonstration dataset (data/karnataka_road_complaints_demo.json). Read-only: it feeds the
// demo heatmap and demo analytics and is never written to the complaints table, so real citizen records stay separate.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

const FILE = process.env.DEMO_DATASET || path.join(config.root, '..', 'data', 'karnataka_road_complaints_demo.json');
const GEO = process.env.GEO_DIR || path.join(config.root, '..', 'data', 'geo', 'processed');
let cache;

function load() {
  if (cache !== undefined) return cache;
  try {
    const { metadata, records } = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (!records.every((r) => r.is_demo === true)) throw new Error('demo dataset contains a record without is_demo=true');
    cache = { metadata, records };
  } catch (e) {
    console.warn(`[civitrace] Demo dataset unavailable (${e.message}). Demo heatmap/analytics are disabled.`);
    cache = null;
  }
  return cache;
}

export const demoAvailable = () => !!load();
export const demoMetadata = () => load()?.metadata || null;

/** Compact points for the map (descriptions are left out to keep the payload small). */
export function demoPoints() {
  const d = load();
  if (!d) return null;
  return {
    metadata: d.metadata,
    points: d.records.map((r) => ({ id: r.complaint_id, district: r.district, taluk: r.taluk, locality: r.locality, lat: r.latitude, lng: r.longitude,
      category: r.complaint_category, severity: r.severity, status: r.complaint_status, reported: r.reported_date, resolved: r.resolved_date, road_type: r.road_type })),
  };
}

export function demoRecord(id) {
  return load()?.records.find((r) => r.complaint_id === id) || null;
}

/** Rows in the shape the district ranking expects. */
export function demoRankingRows() {
  const d = load();
  if (!d) return null;
  return d.records.map((r) => ({
    district_id: r.district, district_name: r.district, status: r.complaint_status === 'Resolved' ? 'resolved' : 'in_progress',
    created_at: r.reported_date, resolved_at: r.resolved_date, due_at: r.sla_due_date, confirmations: 0, reopened_count: r.reopened_count,
    critical: r.severity === 'Critical',
  }));
}

/** Official boundary layers (processed from KSRSAC), or null if the geo folder is missing. */
export function geoFile(layer) {
  const f = path.join(GEO, layer === 'taluks' ? 'karnataka_taluks.geojson' : 'karnataka_districts.geojson');
  return fs.existsSync(f) ? f : null;
}
export function geoManifest() {
  const f = path.join(GEO, 'manifest.json');
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
}
