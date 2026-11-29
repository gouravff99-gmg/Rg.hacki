// Reverse geocoding via OpenStreetMap Nominatim (server-side proxy: rate-limited to 1 request/second, cached,
// generic User-Agent, no user identifiers sent). Coordinates are sent to Nominatim only when the citizen clicks "Detect location".
import { db, now } from '../db.js';
import { bad } from '../errors.js';

const UA = 'CIVITRACE/1.0 (civic complaint platform; reverse geocoding on user request)';
const ALIASES = { davangere: 'davanagere', bangalore: 'bengaluru', mysore: 'mysuru', belgaum: 'belagavi', gulbarga: 'kalaburagi', bellary: 'ballari',
  bijapur: 'vijayapura', shimoga: 'shivamogga', tumkur: 'tumakuru', chikmagalur: 'chikkamagaluru', hubli: 'dharwad', mangalore: 'dakshina kannada',
  mangaluru: 'dakshina kannada', karwar: 'uttara kannada', ramanagara: 'bengaluru south (ramanagara)', chikballapur: 'chikkaballapura', bagalkot: 'bagalkote' };
const norm = (s) => String(s || '').toLowerCase().replace(/\bdistrict\b|[^a-z ()]/g, ' ').replace(/\s+/g, ' ').trim();

function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** Map a geocoder district/city name to a row in our districts table (aliases + small edit distance). */
export function matchDistrict(...names) {
  const rows = db.prepare('SELECT id, name FROM districts').all().map((r) => ({ ...r, n: norm(r.name).replace(/ \(.*\)$/, '') }));
  for (const raw of names.filter(Boolean)) {
    let n = norm(raw);
    n = ALIASES[n] || n.split(' ').map((w) => ALIASES[w] || w).join(' '); // whole-name alias, else per word ("bangalore urban")
    const exact = rows.find((r) => r.n === n || norm(r.name) === n);
    if (exact) return exact;
    const close = rows.map((r) => ({ r, d: lev(r.n, n) })).sort((x, y) => x.d - y.d)[0];
    if (close && close.d <= 2 && n.length >= 4) return close.r;
  }
  return null;
}

let last = 0;
export async function reverseGeocode(lat, lng, fetchImpl = fetch) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw bad('Invalid coordinates');
  const key = `geo:v1:${lat.toFixed(4)},${lng.toFixed(4)}`;
  const cached = db.prepare('SELECT value FROM ai_cache WHERE key = ?').get(key);
  let a;
  if (cached) a = JSON.parse(cached.value);
  else {
    const wait = 1100 - (Date.now() - last);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=17&addressdetails=1&accept-language=en`;
    const res = await fetchImpl(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10000) }).catch(() => null);
    if (!res?.ok) throw bad('Could not look up this location right now. Enter the place and district manually.');
    const j = await res.json();
    a = { ...(j.address || {}), display_name: j.display_name };
    db.prepare('INSERT OR REPLACE INTO ai_cache (key, value, created_at) VALUES (?, ?, ?)').run(key, JSON.stringify(a), now());
  }
  // District only from the geocoder's district fields; a taluk/city name is never promoted to a district.
  const match = matchDistrict(a.state_district, a.county);
  const district = match?.name || (a.state_district ? String(a.state_district).replace(/ District$/i, '') : null);
  const town = a.city || a.town || a.village || a.hamlet || null;
  const locality = a.suburb || a.neighbourhood || a.quarter || a.residential || a.city_district || (a.village && a.village !== town ? a.village : null) || null;
  const taluk = a.county && norm(a.county) !== norm(district) ? String(a.county) : null;
  const place = locality || a.road || town;
  return {
    locality, town, taluk, district, place, district_id: match?.id ?? null, state: a.state || null, road: a.road || null, postcode: a.postcode || null,
    lat, lng,
    label: [locality || town, district, a.state].filter(Boolean).join(', ') || a.display_name || null,
    source: 'OpenStreetMap Nominatim', attribution: '© OpenStreetMap contributors',
  };
}
