// Local duplicate detection: TF-IDF cosine similarity on text + category match + geographic proximity.
const STOP = new Set(('a an and are as at be been but by for from has have in into is it its of on or our that the their there this to was were will with near very please our we my i me us not no any also there here road street area lane one two since days day week weeks').split(' '));

export function tokenize(text) {
  return String(text).toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter((t) => t.length > 2 && !STOP.has(t))
    .map((t) => t.replace(/(ing|ed|es|s)$/, '')) // shortcut: crude stemmer, swap for Porter if recall matters
    .filter((t) => t.length > 2);
}

function tf(tokens) {
  const m = new Map();
  for (const t of tokens) m.set(t, (m.get(t) || 0) + 1);
  return m;
}

export function haversine(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const docText = (c) => `${c.title} ${c.title} ${c.description}`; // title weighted x2

/** Returns candidates sorted by score with explanations. `target` and `pool` items: {id,title,description,category_id,lat,lng}. */
export function findDuplicates(target, pool, { threshold = 0.42, limit = 5 } = {}) {
  const docs = [target, ...pool].map((c) => tf(tokenize(docText(c))));
  const N = docs.length;
  const df = new Map();
  for (const d of docs) for (const t of d.keys()) df.set(t, (df.get(t) || 0) + 1);
  const vec = (d) => {
    const v = new Map();
    let norm = 0;
    for (const [t, n] of d) { const w = n * (Math.log((1 + N) / (1 + df.get(t))) + 1); v.set(t, w); norm += w * w; }
    return { v, norm: Math.sqrt(norm) };
  };
  const tv = vec(docs[0]);
  const out = [];
  pool.forEach((c, i) => {
    const cv = vec(docs[i + 1]);
    let dot = 0;
    const shared = [];
    for (const [t, w] of tv.v) if (cv.v.has(t)) { dot += w * cv.v.get(t); shared.push(t); }
    const text = tv.norm && cv.norm ? dot / (tv.norm * cv.norm) : 0;
    const sameCat = target.category_id === c.category_id;
    const hasGeo = [target.lat, target.lng, c.lat, c.lng].every((x) => x !== null && x !== undefined);
    const distance = hasGeo ? haversine(target, c) : null;
    // proximity: 1 within 150m, linear decay to 0 at 1.5km
    const geo = distance === null ? null : Math.max(0, Math.min(1, 1 - (distance - 150) / 1350));
    const score = geo === null
      ? 0.75 * text + 0.25 * (sameCat ? 1 : 0)
      : 0.55 * text + 0.2 * (sameCat ? 1 : 0) + 0.25 * geo;
    if (score < threshold || text < 0.15) return;
    const reasons = [`${Math.round(text * 100)}% text similarity${shared.length ? ` (shared terms: ${shared.slice(0, 6).join(', ')})` : ''}`];
    if (sameCat) reasons.push('Same category');
    if (distance !== null) reasons.push(distance < 1000 ? `${Math.round(distance)} m apart` : `${(distance / 1000).toFixed(1)} km apart`);
    out.push({ id: c.id, score: Math.round(score * 1000) / 1000, text_score: Math.round(text * 1000) / 1000, distance_m: distance === null ? null : Math.round(distance), reasons });
  });
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}
