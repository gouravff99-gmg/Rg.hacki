// Local, deterministic complaint structurer used when the Claude API is not configured or unavailable.
// It never invents facts: title/description are built only from the citizen's own words.
import { detectScript } from './languages.js';

// Keywords per category slug (English + Kannada + Hindi). Matching is substring-based on lowercased text.
const KEYWORDS = {
  'roads-and-potholes': ['pothole', 'pot hole', 'poth hole', 'road', 'crater', 'tar', 'asphalt', 'speed breaker', 'footpath', 'ರಸ್ತೆ', 'ಗುಂಡಿ', 'ಹೊಂಡ', 'सड़क', 'गड्ढा'],
  'waste-management': ['garbage', 'waste', 'trash', 'rubbish', 'dump', 'debris', 'litter', 'not collected', 'ಕಸ', 'ತ್ಯಾಜ್ಯ', 'कचरा', 'कूड़ा'],
  'water-supply': ['water supply', 'no water', 'drinking water', 'pipeline', 'pipe', 'leak', 'tap', 'water pressure', 'ನೀರು', 'ಪೈಪ್', 'पानी', 'पाइप'],
  'street-lighting': ['streetlight', 'street light', 'street lamp', 'lamp post', 'light not working', 'dark', 'bulb', 'ಬೀದಿ ದೀಪ', 'ದೀಪ', 'स्ट्रीट लाइट', 'बत्ती'],
  'drainage-and-sewage': ['drain', 'drainage', 'sewage', 'sewer', 'gutter', 'overflow', 'waterlogging', 'water logging', 'manhole', 'ಚರಂಡಿ', 'ಒಳಚರಂಡಿ', 'नाली', 'सीवर'],
  'public-safety': ['danger', 'unsafe', 'accident', 'live wire', 'electric wire', 'open manhole', 'collapsed', 'fallen tree', 'stray dog', 'ಅಪಾಯ', 'ಅಪಘಾತ', 'खतरा', 'दुर्घटना'],
  sanitation: ['toilet', 'urinal', 'sanitation', 'mosquito', 'smell', 'stink', 'unhygienic', 'ಶೌಚಾಲಯ', 'ಸೊಳ್ಳೆ', 'शौचालय', 'मच्छर'],
  'public-infrastructure': ['bench', 'park', 'railing', 'bus stop', 'bus shelter', 'signboard', 'wall', 'bridge', 'ಉದ್ಯಾನ', 'ಸೇತುವೆ', 'पार्क', 'पुल'],
};
// Words that explicitly describe a risk to people. Only these raise the suggested priority, and the reason is shown.
export const SAFETY_WORDS = ['accident', 'injured', 'injury', 'child', 'children', 'school', 'live wire', 'electrocut', 'open manhole', 'collapsed', 'fire', 'ಅಪಘಾತ', 'ಮಕ್ಕಳು', 'दुर्घटना', 'बच्चे'];
const TIME_HINT = /(since|for|from)\s+\w+|\d+\s*(day|days|week|weeks|month|months|hour|hours)|yesterday|today|ದಿನ|ವಾರ|दिन|हफ्ते/i;
const RANK = { low: 1, medium: 2, high: 3, critical: 4 };

const tidy = (s) => String(s).replace(/\s+/g, ' ').replace(/\s+([,.!?])/g, '$1').trim();
const sentenceCase = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function makeTitle(text) {
  const first = tidy(text).split(/(?<=[.!?।])\s|\n/)[0].replace(/[,;:\s]+$/, '');
  const t = first.length > 90 ? `${first.slice(0, 87).replace(/\s+\S*$/, '').replace(/[,;:\s]+$/, '')}…` : first;
  return sentenceCase(t);
}

/**
 * @param {object} input { text, language, address, hasPin, districts:[{id,name}] }
 * @param {Array} categories rows from DB: {id, slug, name, default_priority, default_department_id}
 */
export function localDraft(input, categories) {
  const text = tidy(input.text);
  const lower = text.toLowerCase();
  const scores = categories.map((c) => ({ c, hits: (KEYWORDS[c.slug] || []).filter((k) => lower.includes(k.toLowerCase())) }));
  scores.sort((a, b) => b.hits.length - a.hits.length);
  const best = scores[0]?.hits.length ? scores[0] : null;
  const other = categories.find((c) => c.slug === 'other-civic-issues') || categories[0];
  const category = best ? best.c : other;

  const safetyHits = SAFETY_WORDS.filter((w) => lower.includes(w.toLowerCase()));
  let priority = category.default_priority;
  const details = [];
  if (best) details.push(`Category matched on: ${best.hits.slice(0, 4).join(', ')}`);
  else details.push('No category keywords matched; filed under "Other civic issues" for an administrator to classify.');
  if (safetyHits.length && RANK[priority] < RANK.high) {
    priority = 'high';
    details.push(`Suggested priority raised to high because the description mentions: ${safetyHits.join(', ')}`);
  }

  const district = (input.districts || []).find((d) => lower.includes(d.name.toLowerCase().split(' (')[0]));
  const missing = [];
  if (!input.address && !input.hasPin) missing.push('Exact location (street, landmark or a map pin)');
  if (!TIME_HINT.test(text)) missing.push('How long the problem has existed');
  if (text.length < 40) missing.push('More detail about what you saw and who is affected');
  const script = detectScript(text);
  if (script && script !== 'en') missing.push('Automatic translation needs the AI service, which is not configured; your text is kept as written.');

  return {
    title: makeTitle(text),
    description: sentenceCase(text),
    category_id: category.id,
    priority,
    location_text: input.address || null,
    district_id: district?.id ?? null,
    details,
    missing_information: missing,
    clarifying_questions: [],
    detected_language: script || 'en',
    user_language_summary: null,
  };
}
