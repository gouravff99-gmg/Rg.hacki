// RAG retrieval quality evaluation against the REAL indexed rg-folder documents.
// Ground truth below was verified manually by reading the extracted page text (physical PDF page numbers).
// Usage: npm run kb:eval      Writes nothing; prints per-question results and summary metrics.
import { retrieve, listDocuments } from '../../src/services/knowledge.js';

const IRC = 'irc.gov.in.138.2023.pdf';
const RURAL = 'Managing Maintenance of  rural roads.pdf';
const CASES = [
  { q: 'How should potholes on a bituminous road be repaired?', road: 'municipal_road', file: IRC, pages: [37, 38, 50], must: /premix|patch/i },
  { q: 'What causes potholes to form?', road: 'unknown', file: IRC, pages: [37], must: /cause/i },
  { q: 'Treatment for alligator cracking in the pavement', road: 'state_road', file: IRC, pages: [24], must: /alligator/i },
  { q: 'How to treat ravelling of the bituminous surface', road: 'unknown', file: IRC, pages: [37], must: /ravel/i },
  { q: 'Pavement edge breaking and worn out shoulders repair', road: 'municipal_road', file: IRC, pages: [39, 40], must: /edge/i },
  { q: 'Tools and equipment needed for pothole patching', road: 'unknown', file: IRC, pages: [50], must: /equipment|tool/i },
  { q: 'Routine maintenance activities for rural roads', road: 'rural_road', file: RURAL, pages: [4], must: /routine/i },
  { q: 'How often is periodic maintenance (renewal of surface) needed on rural roads?', road: 'rural_road', file: RURAL, pages: [4], must: /periodic|5 to 6 year/i },
  { q: 'ರಸ್ತೆಯ ಗುಂಡಿಯನ್ನು ಹೇಗೆ ದುರಸ್ತಿ ಮಾಡಬೇಕು?', road: 'unknown', file: IRC, pages: [37, 38, 50], must: /pothole|patch/i, lang: 'kn' },
  { q: 'सड़क के गड्ढे की मरम्मत कैसे करें?', road: 'unknown', file: IRC, pages: [37, 38, 50], must: /pothole|patch/i, lang: 'hi' },
];
const NEGATIVE = ['What is the monthly salary of a PWD junior engineer?', 'Who won the cricket world cup?', 'How do I apply for a passport?'];

const docs = listDocuments().filter((d) => d.active);
for (const f of [IRC, RURAL]) {
  const d = docs.find((x) => x.file_name === f);
  if (!d || !['indexed', 'requires_review'].includes(d.status)) { console.error(`${f} is not indexed yet (run npm run kb:ingest)`); process.exit(1); }
}
const idOf = (f) => docs.find((x) => x.file_name === f).id;
let top1 = 0, topk = 0, rr = 0, citeOk = 0, citeTotal = 0, failures = 0, modes = new Set();
for (const c of CASES) {
  let r;
  await new Promise((ok) => setTimeout(ok, 4000)); // stay under the free-tier per-minute embedding quota
  try { r = await retrieve({ text: c.q, roadType: c.road, topK: 4 }); } catch (e) { failures++; console.log(`FAIL  ${c.q}: ${e.message}`); continue; }
  modes.add(r.mode);
  const rank = r.retrieved_documents.findIndex((d) => d.document_id === idOf(c.file) && c.pages.includes(d.page_number));
  if (rank === 0) top1++;
  if (rank >= 0) { topk++; rr += 1 / (rank + 1); }
  for (const d of r.retrieved_documents) if (d.document_id === idOf(c.file) && c.pages.includes(d.page_number)) { citeTotal++; if (c.must.test(d.relevant_passage)) citeOk++; }
  const got = r.retrieved_documents.map((d) => `${d.document_title.slice(0, 18)} p${d.page_number} (${d.relevance_score})`).join(' | ');
  console.log(`${rank === 0 ? 'TOP1' : rank > 0 ? `@${rank + 1}  ` : 'MISS'}  [${c.lang || 'en'}] ${c.q}\n      [${r.mode}] expected ${c.file.slice(0, 18)} p${c.pages.join('/')} -> ${got || r.retrieval_status}${r.semantic_error ? ` (semantic error: ${r.semantic_error.slice(0, 80)})` : ''}`);
}
let unsupported = 0;
for (const q of NEGATIVE) {
  await new Promise((ok) => setTimeout(ok, 4000));
  const r = await retrieve({ text: q, roadType: 'unknown', topK: 4 });
  if (r.retrieved_documents.length) unsupported++;
  console.log(`${r.retrieved_documents.length ? 'LEAK' : 'NONE'}  [negative] ${q} -> ${r.retrieval_status}${r.retrieved_documents[0] ? ` (top score ${r.retrieved_documents[0].relevance_score})` : ''}`);
}
const n = CASES.length;
console.log(`\nRetrieval mode(s): ${[...modes].join(', ')}`);
console.log(`Correct source+page @1: ${top1}/${n} (${Math.round((100 * top1) / n)}%)   @4: ${topk}/${n} (${Math.round((100 * topk) / n)}%)   MRR: ${(rr / n).toFixed(2)}`);
console.log(`Passages on an expected page that contain the expected topic: ${citeOk}/${citeTotal}`);
console.log(`Off-topic questions that still returned passages (unsupported-answer risk): ${unsupported}/${NEGATIVE.length}`);
console.log(`Retrieval failures: ${failures}`);
