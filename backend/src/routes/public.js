// Public, read-only endpoints (no sign-in). Only aggregated district statistics leave this router: never names, contact
// details, addresses, photos or complaint text (publicDistrict is an explicit allow-list).
import { Router } from 'express';
import { buildRanking, publicSource, citizenDistrict } from '../services/districtRanking.js';
import { publicDistrict } from '../services/ranking.js';
import { geoFile } from '../services/demo.js';

export const publicRoutes = Router();

publicRoutes.get('/districts/ranking', (req, res) => {
  const r = buildRanking(publicSource());
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    source: r.source, synthetic: r.synthetic, label: r.label, period: r.period, as_of: r.as_of, generated_at: r.generated_at,
    min_complaints: r.min_complaints, weights: r.weights, component_labels: r.component_labels, bands: r.bands, methodology: r.methodology,
    states: r.states, districts: r.districts.map((d) => ({ ...publicDistrict(d), centroid: d.centroid, nearby: d.nearby, aliases: d.aliases })),
    // Only for the signed-in citizen, and only their own district name (from their latest complaint).
    my_district: citizenDistrict(req.user),
  });
});

// Official district boundaries (public KSRSAC data) for the performance map.
publicRoutes.get('/geo/districts', (_req, res) => {
  const f = geoFile('districts');
  if (!f) return res.status(404).json({ error: 'Boundary layer not available' });
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.type('application/geo+json').sendFile(f);
});
