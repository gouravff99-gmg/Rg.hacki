// Lists every interface string and reports which are missing from each locale.
// Usage: node scripts/i18n-check.mjs [--json]   (exit code 1 if any locale misses a key)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const files = [];
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) { if (f !== 'locales') walk(p); } else if (/\.(jsx?|mjs)$/.test(f)) files.push(p); } })(src);

// Guard: a local variable or parameter named `t` would shadow the translation function (crashes at runtime).
const shadow = [];
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  if (!/import \{[^}]*\bt\b[^}]*\} from '[^']*i18n\.jsx'/.test(s)) continue;
  s.split('\n').forEach((line, i) => { if (/\b(const|let|var) t\b|\(t\)\s*=>|\(t,\s*\w+\)\s*=>/.test(line)) shadow.push(`${path.relative(src, f)}:${i + 1}`); });
}
if (shadow.length) { console.error(`t() is shadowed by a local variable in:\n  ${shadow.join('\n  ')}`); process.exit(1); }

const keys = new Set();
const unescape = (s) => s.replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\\/g, '\\');
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  for (const m of s.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)) keys.add(unescape(m[1]));
  for (const m of s.matchAll(/\bt\("((?:[^"\\]|\\.)*)"/g)) keys.add(unescape(m[1]));
}
// Keys passed to t() through variables (data values, label tables).
const DYNAMIC = [
  // statuses / SLA / roles / priorities (lib/format.js, ui.jsx)
  'Submitted', 'Under Review', 'Assigned', 'In Progress', 'Resolved', 'Rejected', 'Overdue', 'Within SLA', 'Approaching deadline', 'Resolved in SLA', 'Resolved late', 'Closed',
  'On track', 'At risk', 'Met', 'Late', 'Citizen', 'Administrator', 'Department official', 'low', 'medium', 'high', 'critical',
  // heatmap data values
  'Pothole', 'Road crack', 'Damaged surface', 'Waterlogging', 'Road erosion', 'Damaged shoulder', 'Other road damage', 'Low', 'Medium', 'High', 'Critical', 'Moderate',
  'low concentration', 'moderate concentration', 'high concentration', 'critical concentration', 'District', 'Taluk', 'Locality',
  'Karnataka overview: concentration of road complaints across all 31 districts.', 'Zooming into Bengaluru Urban.', 'The locality with the highest concentration in Bengaluru Urban.',
  'Category mix here: potholes, cracks and waterlogging (see the insights panel).', 'Moving to Mysuru.', 'Compare: the top locality in Mysuru and its pattern.',
  'Back to the state view. Use the filters to explore further.',
  // navigation (components/Shell.jsx)
  'Operations', 'Overview', 'Complaints', 'Map', 'Duplicate review', 'District performance', 'Configuration', 'Departments & SLA', 'Knowledge base & AI', 'Field work',
  'My assignments', 'Department', 'Dashboard', 'Assigned complaints', 'My civic reports', 'Report an issue', 'My complaints', 'Road issue heatmap', 'Karnataka heatmap',
  'Notifications', 'Profile',
  // login roles, district table columns, escalation reasons (server-defined labels)
  'Department manager', 'Admin', 'Roads department manager', 'Score', 'Total', 'Pending', 'Avg. time', 'Resolution rate', 'SLA compliance', 'Reopened', 'Trend (SLA)',
  'SLA at risk', 'SLA deadline passed', 'Overdue by more than a full SLA window', 'Unknown locality',
  // district names (official spellings used by the app)
  'Karnataka', 'Bagalkote', 'Ballari', 'Belagavi', 'Bengaluru Rural', 'Bengaluru South (Ramanagara)', 'Bengaluru Urban', 'Bidar', 'Chamarajanagar', 'Chikkaballapura',
  'Chikkamagaluru', 'Chitradurga', 'Dakshina Kannada', 'Davanagere', 'Dharwad', 'Gadag', 'Hassan', 'Haveri', 'Kalaburagi', 'Kodagu', 'Kolar', 'Koppal', 'Mandya',
  'Mysuru', 'Raichur', 'Shivamogga', 'Tumakuru', 'Udupi', 'Uttara Kannada', 'Vijayanagara', 'Vijayapura', 'Yadgir',
];
DYNAMIC.forEach((k) => keys.add(k));

const sorted = [...keys].sort((a, b) => a.localeCompare(b));
if (process.argv.includes('--json')) { console.log(JSON.stringify(sorted, null, 1)); process.exit(0); }
let missing = 0;
for (const lang of ['kn', 'hi']) {
  const dict = (await import(path.join(src, 'lib', 'locales', `${lang}.js`).replace(/\\/g, '/').replace(/^([A-Za-z]):/, 'file:///$1:'))).default;
  const miss = sorted.filter((k) => !dict[k]);
  const extra = Object.keys(dict).filter((k) => !keys.has(k));
  missing += miss.length;
  console.log(`${lang}: ${sorted.length - miss.length}/${sorted.length} translated${miss.length ? `; missing ${miss.length}` : ''}${extra.length ? `; ${extra.length} unused` : ''}`);
  if (process.argv.includes('--verbose')) miss.slice(0, 50).forEach((k) => console.log('   -', k));
}
process.exit(missing ? 1 : 0);
