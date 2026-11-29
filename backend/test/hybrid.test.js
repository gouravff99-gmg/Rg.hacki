// End-to-end tests for the hybrid pipeline: knowledge-base ingestion (real pypdf extraction of generated PDFs),
// hybrid retrieval, vision -> Gemini grounded drafting -> Claude fallback -> local fallback, Rule Engine, storage,
// reopen workflow and provider monitoring. LLM and embedding calls are stubbed; everything else is real.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'civitrace-hybrid-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.FORENSICS = 'off'; // image authenticity has its own test file
process.env.DATASET_DIR = path.join(dir, 'no-dataset');
process.env.GEMINI_API_KEY = '';
process.env.GEMINI_MODEL = '';
process.env.KB_MIN_SCORE = '0.2'; // the hashed bag-of-words stub gives lower cosines than real embeddings
process.env.KB_BACKOFF_MS = '1';
process.env.ANTHROPIC_API_KEY = ''; // never call the real API from tests (an empty value also stops .env from supplying one)

/** Minimal valid PDF with one Helvetica text page per entry (lines = array of strings). */
function makePdf(pages) {
  const esc = (t) => t.replace(/[\\()]/g, (m) => `\\${m}`);
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(' ')}] /Count ${pages.length} >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  pages.forEach((lines, i) => {
    const stream = `BT /F1 10 Tf 50 750 Td 14 TL ${lines.map((l) => `(${esc(l)}) Tj T*`).join(' ')} ET`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`);
    objs.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => { const at = Buffer.byteLength(out); out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
const IRC = makePdf([
  ['Pothole repair. Potholes in bituminous surfacing shall be repaired by patching.', 'Cut the pothole to a rectangular shape, clean, apply tack coat and fill with premix.', 'Compact the patch and finish it flush with the surrounding surface.'],
  ['Crack sealing. Cracks wider than 3 mm should be sealed with bitumen emulsion or crack sealant.', 'Alligator cracking indicates structural failure and needs patching or overlay.'],
  ['Drainage. Water stagnation on the carriageway damages the bituminous surface.', 'Clear side drains and restore the camber so that water drains off the road surface.'],
]);
const RURAL = makePdf([
  ['Rural road shoulders. Erosion of shoulders and edge drop must be repaired before monsoon.', 'Fill eroded shoulders with suitable soil or gravel and compact to the edge of the pavement.'],
]);
const NH = makePdf([
  ['National highway maintenance. Unsafe surface conditions and black spots must be inspected.', 'Accident prone stretches need immediate barricading and repair of the broken surface.'],
]);

// RG folder fixture with two of the manifest's files (others are reported missing, never invented).
const rg = path.join(dir, 'rg folder');
fs.mkdirSync(rg);
fs.writeFileSync(path.join(rg, 'irc.gov.in.138.2023.pdf'), IRC);
fs.writeFileSync(path.join(rg, 'Managing Maintenance of  rural roads.pdf'), RURAL);
process.env.RG_FOLDER = rg;

// Deterministic embedding stub: hashed bag of words.
const words = (t) => t.toLowerCase().match(/[a-z]{3,}/g) || [];
const fakeEmbed = async (texts) => texts.map((t) => {
  const v = new Array(128).fill(0);
  for (const w of words(t)) { let h = 0; for (const ch of w.slice(0, 6)) h = (h * 31 + ch.charCodeAt(0)) % 128; v[h] += 1; }
  return v.some(Boolean) ? v : (v[0] = 1, v);
});

let server, base, m;
before(async () => {
  m = {
    seed: await import('../src/seed.js'), app: await import('../src/app.js'), db: await import('../src/db.js'),
    ai: await import('../src/services/ai.js'), gemini: await import('../src/services/gemini.js'), kb: await import('../src/services/knowledge.js'),
    providers: await import('../src/services/providers.js'),
  };
  m.seed.seed();
  m.gemini.setEmbedForTests(fakeEmbed);
  await new Promise((r) => { server = m.app.createApp().listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => server.close());

function client() {
  let cookie = '';
  const call = async (method, url, body) => {
    const isForm = body instanceof FormData;
    const res = await fetch(base + url, { method, headers: { ...(cookie && { cookie }), ...(body && !isForm && { 'content-type': 'application/json' }) }, body: body ? (isForm ? body : JSON.stringify(body)) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text() };
  };
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), del: (u) => call('DELETE', u) };
}
const login = async (email, password) => { const c = client(); assert.equal((await c.post('/auth/login', { email, password })).status, 200); return c; };
let n = 0;
const register = async () => { const c = client(); assert.equal((await c.post('/auth/register', { name: 'Hybrid Citizen', email: `h${Date.now()}${n++}@x.io`, password: 'abc12345' })).status, 201); return c; };
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const form = (fields) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.append(k, String(v)); return f; };

// ---- Gemini stub: vision and drafting share generateContent; the test sets what each returns. ----
let vision = null, draftReply = null, geminiError = null, lastDraftPrompt = '';
const kbIds = (p) => [...p.matchAll(/\[(kb_\d+)\]/g)].map((x) => x[1]);
const geminiStub = { generateContent: async (p) => {
  if (geminiError) throw geminiError();
  if (p.config.responseJsonSchema.properties.is_road_scene) return { text: JSON.stringify(vision) };
  lastDraftPrompt = p.contents[0].parts[0].text;
  const reply = typeof draftReply === 'function' ? draftReply(lastDraftPrompt) : draftReply;
  return { text: typeof reply === 'string' ? reply : JSON.stringify(reply) };
} };
const draftFor = (o) => (prompt) => ({
  title: o.title, description: o.description || o.title, category_id: o.category_id, department_id: 1, priority: o.priority || 'medium', damage_category: o.damage || 'unknown',
  location_text: null, district_id: null, details: [], missing_information: [], clarifying_questions: [], detected_language: o.lang || 'en',
  user_language_summary: o.summary || null, classification_explanation: 'test', confidence: 0.99, rag_sources: [],
  recommended_action: 'Arrange site inspection and appropriate maintenance',
  technical_guidance: kbIds(prompt).length ? 'Cut, clean, tack coat, fill and compact the patch [kb].' : 'Insufficient supporting information in the current knowledge base.',
  guidance_sources: [...kbIds(prompt).slice(0, 1), 'kb_999999'], // one real citation + one fabricated (must be dropped)
});

test('knowledge base: rg-folder import, page-level chunks, duplicates, versions, corrupt PDF, road filters', async () => {
  const admin = await login('admin@civitrace.demo', 'Admin@2026');
  const imp = await admin.post('/admin/kb/import-rg', {});
  assert.equal(imp.status, 202);
  assert.deepEqual(imp.data.results.filter((r) => r.result === 'queued').map((r) => r.file).sort(), ['Managing Maintenance of  rural roads.pdf', 'irc.gov.in.138.2023.pdf']);
  assert.equal(imp.data.results.filter((r) => r.result === 'missing').length, 4, 'missing PDFs are reported, not fabricated');
  const nh = await admin.post('/admin/kb/documents', (() => { const f = form({ title: 'NH maintenance note (fixture)', organization: 'Test', road_type: 'national_highway' }); f.append('file', new Blob([NH]), 'nh.pdf'); return f; })());
  assert.equal(nh.status, 202);
  const bad = await admin.post('/admin/kb/documents', (() => { const f = form({ title: 'Broken file' }); f.append('file', new Blob([Buffer.from('%PDF-1.4 this is not really a pdf')]), 'broken.pdf'); return f; })());
  assert.equal(bad.status, 202);
  const notPdf = await admin.post('/admin/kb/documents', (() => { const f = form({ title: 'Not a pdf' }); f.append('file', new Blob([PNG]), 'x.pdf'); return f; })());
  assert.equal(notPdf.status, 400);
  const citizen = await register();
  assert.equal((await citizen.get('/admin/kb/documents')).status, 403, 'admin only');
  await m.kb.ingestionIdle();

  const docs = (await admin.get('/admin/kb/documents')).data.documents;
  const irc = docs.find((d) => d.file_name === 'irc.gov.in.138.2023.pdf');
  assert.equal(irc.status, 'indexed'); assert.equal(irc.page_count, 3); assert.equal(irc.chunk_count, 3); assert.equal(irc.embedded_count, 3);
  assert.equal(irc.title, 'IRC:82-2023 Code of Practice for Maintenance of Bituminous Roads (Second Revision)', 'metadata from the manifest');
  const broken = docs.find((d) => d.title === 'Broken file');
  assert.equal(broken.status, 'failed'); assert.match(broken.error, /extraction failed/i);
  const chunks = (await admin.get(`/admin/kb/documents/${irc.id}/chunks`)).data.chunks;
  assert.deepEqual(chunks.map((c) => c.page), [1, 2, 3], 'every chunk keeps its page number');
  assert.match(chunks[1].text, /Crack sealing/);

  // Same bytes again = duplicate; new bytes under the same file name = version 2 (old one excluded from retrieval).
  assert.equal((await admin.post('/admin/kb/import-rg', {})).data.results.find((r) => r.file === 'irc.gov.in.138.2023.pdf').result, 'already_indexed');
  const v2 = makePdf([['Rural road shoulders (revised). Erosion of shoulders and edge drop must be repaired before monsoon.', 'Fill eroded shoulders with gravel and compact to the pavement edge.']]);
  const up = await admin.post('/admin/kb/documents', (() => { const f = form({ title: 'Managing Maintenance of Rural Roads (revised)', road_type: 'rural_road' }); f.append('file', new Blob([v2]), 'Managing Maintenance of  rural roads.pdf'); return f; })());
  assert.equal(up.data.document.version, 2, 'same file name, new bytes -> version 2');
  await m.kb.ingestionIdle();

  // Hybrid retrieval with real page citations and road-type filtering.
  const s = (await admin.get('/admin/kb/search?q=pothole%20patching%20repair&road_type=municipal_road')).data;
  assert.equal(s.retrieval_status, 'SUCCESS'); assert.equal(s.mode, 'hybrid');
  assert.equal(s.retrieved_documents[0].document_title, irc.title);
  assert.equal(s.retrieved_documents[0].page_number, 1);
  assert.match(s.retrieved_documents[0].relevant_passage, /patching/);
  assert.equal(s.retrieved_documents[0].score_type, 'cosine');
  assert.ok(s.retrieved_documents.every((d) => ['all', 'municipal_road'].includes(d.road_type)), 'rural / NH documents filtered out for a city road');
  const rural = (await admin.get('/admin/kb/search?q=shoulder%20erosion%20edge%20drop&road_type=rural_road')).data;
  assert.equal(rural.retrieved_documents[0].road_type, 'rural_road');
  assert.ok(rural.retrieved_documents.every((d) => d.document_id !== docs.find((x) => x.file_name === 'Managing Maintenance of  rural roads.pdf').id), 'superseded version excluded');
  const none = (await admin.get('/admin/kb/search?q=zebra%20giraffe%20volcano')).data;
  assert.equal(none.retrieval_status, 'NO_RELEVANT_RESULTS', 'irrelevant query returns nothing instead of padding');

  // Embedding failure -> REQUIRES_REVIEW (never INDEXED), keyword retrieval still works.
  m.gemini.setEmbedForTests(async () => { throw new m.gemini.AiUnavailable('The Gemini API key was rejected.', 'auth'); });
  assert.equal((await admin.post(`/admin/kb/documents/${irc.id}/reindex`, { reembed: true })).status, 202);
  await m.kb.ingestionIdle();
  const after = (await admin.get('/admin/kb/documents')).data.documents.find((d) => d.id === irc.id);
  assert.equal(after.status, 'requires_review'); assert.equal(after.embedded_count, 0);
  assert.equal(after.display_state, 'REQUIRES_REVIEW'); assert.equal(after.failed_embeddings, 3); assert.equal(after.pending_embeddings, 3);
  assert.match(after.embedding_error, /rejected/, 'a permanent error stops at once and is reported');
  m.gemini.setEmbedForTests(null);
  process.env.GEMINI_API_KEY = '';
  const kw = (await admin.get('/admin/kb/search?q=crack%20sealing%20bitumen')).data;
  assert.equal(kw.mode, 'keyword'); assert.equal(kw.retrieved_documents[0].page_number, 2); assert.equal(kw.retrieved_documents[0].score_type, 'bm25_normalized');
  m.gemini.setEmbedForTests(fakeEmbed);
  await admin.post(`/admin/kb/documents/${irc.id}/reindex`, {});
  await m.kb.ingestionIdle();
  assert.equal((await admin.get('/admin/kb/documents')).data.documents.find((d) => d.id === irc.id).status, 'indexed');
});

test('ten complaint scenarios through vision -> RAG -> Gemini -> Rule Engine -> storage', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  m.gemini.setGeminiForTests(geminiStub);
  const c = await register();
  const meta = (await c.get('/meta')).data;
  const catId = (slug) => meta.categories.find((x) => x.slug === slug).id;
  const deptCode = (id) => meta.departments.find((d) => d.id === id)?.code ?? null;
  const roads = catId('roads-and-potholes');
  const scenarios = [
    { name: '1 large pothole near bus stand', text: 'There is a large pothole near the bus stand in Davangere. Vehicles are struggling to pass.', road: 'municipal_road', vision: ['pothole', 'high'], dept: 'RDI', priority: 'high', issue: 'POTHOLE', page: 1 },
    { name: '2 multiple road cracks', text: 'Multiple cracks are spreading across the road surface near the market.', road: 'state_road', vision: ['alligator_crack', 'moderate'], dept: 'KPWD', priority: 'medium', issue: 'ROAD_CRACK', page: 2 },
    { name: '3 water on damaged road', text: 'Water accumulates on the damaged road after rain and stays for days.', road: 'municipal_road', vision: ['waterlogging', 'moderate'], dept: 'DSW', priority: 'medium', issue: 'WATERLOGGING', page: 3 },
    { name: '4 shoulder erosion', text: 'The road shoulder has eroded badly with a deep edge drop near the village.', road: 'rural_road', vision: ['road_erosion', 'high'], dept: 'RDPR', priority: 'high', issue: 'ROAD_EROSION', ruralSource: true },
    { name: '5 unsafe surface', text: 'Unsafe broken surface on the highway, a bike accident happened yesterday.', road: 'national_highway', vision: ['broken_road', 'high'], dept: 'NHW', priority: 'critical', issue: 'SURFACE_DETERIORATION' },
    { name: '6 no image', text: 'Big pothole in front of the school gate, please repair it soon.', road: 'municipal_road', textDamage: 'pothole', dept: 'RDI', priority: 'high', issue: 'POTHOLE', noPhoto: true },
    { name: '7 no GPS', text: 'Pothole on the main road near the temple, getting bigger every week.', road: 'municipal_road', vision: ['pothole', 'low'], dept: 'RDI', priority: 'low', issue: 'POTHOLE', noGps: true },
    { name: '8 Kannada', text: 'ನಮ್ಮ ರಸ್ತೆಯಲ್ಲಿ ದೊಡ್ಡ ಗುಂಡಿ ಇದೆ.', lang: 'kn', road: 'municipal_road', vision: ['pothole', 'high'], dept: 'RDI', priority: 'high', issue: 'POTHOLE', summary: { title: 'ರಸ್ತೆಯಲ್ಲಿ ದೊಡ್ಡ ಗುಂಡಿ', description: 'ರಸ್ತೆಯಲ್ಲಿ ದೊಡ್ಡ ಗುಂಡಿ ವರದಿಯಾಗಿದೆ.' } },
    { name: '9 Hindi', text: 'हमारी सड़क पर बड़ा गड्ढा है, गाड़ियाँ फँस रही हैं।', lang: 'hi', road: 'state_road', vision: ['pothole', 'moderate'], dept: 'KPWD', priority: 'medium', issue: 'POTHOLE', summary: { title: 'सड़क पर बड़ा गड्ढा', description: 'सड़क पर बड़ा गड्ढा बताया गया है।' } },
    { name: '10 English, unknown road owner', text: 'Deep pothole on the road outside my house, two wheelers keep falling.', road: undefined, vision: ['pothole', 'high'], dept: null, priority: 'high', issue: 'POTHOLE', jurisdiction: 'PENDING_JURISDICTION_REVIEW' },
  ];
  for (const [i, s] of scenarios.entries()) {
    let analysisId;
    if (s.vision) {
      vision = { is_road_scene: true, damage_category: s.vision[0], explanation: `Visible ${s.vision[0]}`, severity: s.vision[1], severity_basis: 'visible extent', image_quality: 'good', confidence: 0.8, other_visible_issues: [] };
      const v = await c.post('/complaints/analyze-image', (() => { const f = new FormData(); f.append('image', new Blob([Buffer.concat([PNG, Buffer.from(`s${i}`)])]), 'road.png'); return f; })());
      assert.equal(v.status, 200, s.name); analysisId = v.data.analysis_id;
    }
    draftReply = draftFor({ title: `Scenario ${s.name}`, category_id: roads, damage: s.textDamage || s.vision?.[0], lang: s.lang, summary: s.summary, priority: 'medium' });
    const r = await c.post('/complaints/draft', { text: s.text, language: s.lang || 'en', road_type: s.road, analysis_id: analysisId, photo_attached: !s.noPhoto });
    assert.equal(r.status, 200, `${s.name}: ${JSON.stringify(r.data)}`);
    const { analysis: a, draft: d } = r.data;
    assert.equal(r.data.engine, 'gemini', s.name);
    assert.equal(a.image_analysis.status, s.vision ? 'COMPLETED' : 'NO_PHOTO', s.name);
    assert.equal(a.rules.issue_type, s.issue, s.name);
    assert.equal(deptCode(d.department_id), s.dept, s.name);
    assert.equal(d.jurisdiction_status, s.jurisdiction || 'ASSIGNED_BY_RULE', s.name);
    assert.equal(d.priority, s.priority, `${s.name}: ${a.rules.priority_basis.join('; ')}`);
    assert.equal(d.sla_hours, { low: 336, medium: 168, high: 72, critical: 24 }[s.priority], s.name);
    assert.equal(a.rules.sla.is_demo_configuration, true);
    assert.equal(d.original_text, s.text, 'original text preserved exactly');
    if (s.summary) { assert.equal(d.detected_language, s.lang); assert.deepEqual(d.user_language_summary, s.summary); assert.notEqual(d.title, s.summary.title, 'translation kept separately'); }
    // RAG grounding: real retrieved passage cited, fabricated citation dropped.
    assert.equal(a.rag.retrieval_status, 'SUCCESS', s.name);
    assert.equal(a.guidance.status, 'GROUNDED', s.name);
    assert.deepEqual(a.guidance.dropped_citations, ['kb_999999']);
    assert.ok(a.guidance.sources.length === 1 && a.guidance.sources[0].page_number >= 1);
    if (s.page) assert.ok(a.rag.retrieved_documents.some((x) => x.page_number === s.page && /IRC:82/.test(x.document_title)), `${s.name}: expected IRC page ${s.page}`);
    if (s.ruralSource) assert.ok(a.rag.retrieved_documents.some((x) => x.road_type === 'rural_road'));
    if (s.road === 'municipal_road' || !s.road) assert.ok(a.rag.retrieved_documents.every((x) => x.road_type === 'all'), 'no rural / NH guidance for city or unknown roads');
    assert.ok(lastDraftPrompt.includes('<kb_passages>') && lastDraftPrompt.includes(a.rag.retrieved_documents[0].relevant_passage.slice(0, 40)));
    // Submit and check what is stored.
    const sub = await c.post('/complaints', form({ title: d.title, description: `${d.description} — reported for testing`, category_id: d.category_id, address: 'Test street, Davanagere',
      lat: s.noGps ? undefined : 14.46, lng: s.noGps ? undefined : 75.92, ai_assisted: 'true', original_text: s.text, input_language: s.lang || 'en', suggested_priority: d.priority,
      suggested_department_id: d.department_id ?? undefined, damage_category: d.damage_category, road_type: s.road, draft_id: r.data.draft_id }));
    assert.equal(sub.status, 201, `${s.name}: ${JSON.stringify(sub.data)}`);
    const det = (await c.get(`/complaints/${sub.data.code}`)).data;
    assert.equal(det.ai_analysis.rules.issue_type, s.issue);
    assert.equal(det.ai_analysis.guidance.sources[0].document_title, a.guidance.sources[0].document_title);
    assert.equal(det.road_type, s.road || 'unknown');
    assert.equal(det.lat, s.noGps ? null : 14.46);
  }
  // A draft id cannot be reused by another citizen (analysis is bound to the requester).
  const other = await register();
  const r = await c.post('/complaints/draft', { text: 'Pothole near the bus stand again today', language: 'en', road_type: 'municipal_road' });
  const steal = await other.post('/complaints', form({ title: 'Stolen draft title', description: 'Trying to reuse another draft id here.', category_id: roads, address: 'x street', draft_id: r.data.draft_id }));
  assert.equal(steal.status, 400);
  m.gemini.setGeminiForTests(null);
});

test('failure handling: quota/auth/timeout/invalid JSON -> Claude Haiku -> rules; unclear photo; RAG down', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  m.gemini.setGeminiForTests(geminiStub);
  const c = await register();
  const roads = (await c.get('/meta')).data.categories.find((x) => x.slug === 'roads-and-potholes').id;
  let claudePrompt = null, claudeFails = false;
  m.ai.setAiClientForTests({ beta: { messages: { parse: async (p) => {
    claudePrompt = p.messages[0].content;
    if (claudeFails) throw Object.assign(new Error('Service unavailable'), { status: 503 });
    const ids = kbIds(claudePrompt);
    return { stop_reason: 'end_turn', parsed_output: { title: 'Pothole near bus stand', description: 'Large pothole near the bus stand.', category_id: roads, priority: 'high', damage_category: 'pothole',
      location_text: null, district_id: null, details: [], missing_information: [], clarifying_questions: [], detected_language: 'en', user_language_summary: null,
      technical_guidance: 'Patch the pothole after cutting and cleaning.', guidance_sources: ids.slice(0, 1) } };
  } } } });
  const text = 'There is a large pothole near the bus stand in Davangere.';
  const errors = {
    quota: () => Object.assign(new Error('quota'), { status: 429 }),
    auth: () => Object.assign(new Error('bad key'), { status: 401 }),
    timeout: () => Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }),
  };
  for (const [kind, err] of Object.entries(errors)) {
    geminiError = err;
    const r = (await c.post('/complaints/draft', { text, language: 'en', road_type: 'municipal_road' })).data;
    assert.equal(r.engine, 'claude', kind);
    assert.equal(r.model, 'claude-haiku-5-5');
    assert.equal(r.analysis.providers[0].provider, 'gemini'); assert.equal(r.analysis.providers[0].kind, kind);
    assert.ok(claudePrompt.includes('<kb_passages>') && kbIds(claudePrompt).length, 'Claude gets the same retrieved evidence');
    assert.equal(r.analysis.guidance.status, 'GROUNDED');
    assert.equal(r.draft.priority, 'high'); assert.equal(r.analysis.rules.jurisdiction.status, 'ASSIGNED_BY_RULE');
  }
  geminiError = null;
  draftReply = 'this is {not json';
  assert.equal((await c.post('/complaints/draft', { text, language: 'en' })).data.engine, 'claude', 'invalid Gemini JSON falls back');

  // Both providers down: rules + local drafter; RAG passages still retrieved; no guidance invented; submission works.
  geminiError = errors.quota; claudeFails = true;
  const local = (await c.post('/complaints/draft', { text, language: 'en', road_type: 'municipal_road' })).data;
  assert.equal(local.engine, 'local');
  assert.equal(local.analysis.guidance.status, 'AI_UNAVAILABLE'); assert.equal(local.analysis.guidance.text, null);
  assert.equal(local.analysis.rag.retrieval_status, 'SUCCESS', 'RAG is independent of the LLM provider');
  assert.equal(local.draft.priority, 'high'); assert.ok(local.analysis.rules.review_reasons.some((x) => /rules only/.test(x)));
  const sub = await c.post('/complaints', form({ title: local.draft.title, description: local.draft.description, category_id: local.draft.category_id, address: 'Bus stand road', draft_id: local.draft_id }));
  assert.equal(sub.status, 201);

  // Provider monitor shows the failures and never leaks the key.
  const admin = await login('admin@civitrace.demo', 'Admin@2026');
  const st = (await admin.get('/admin/ai-status')).data;
  assert.equal(st.primary.status, 'degraded'); assert.ok(st.primary.quota_errors >= 1);
  assert.equal(st.secondary.status, 'degraded'); assert.ok(st.secondary.successes >= 4);
  assert.equal(st.secondary.model, 'claude-haiku-5-5'); assert.equal(st.secondary.image_analysis, true, 'Claude is the photo-analysis fallback');
  assert.ok(!JSON.stringify(st).includes('test-key'));
  geminiError = null; claudeFails = false;

  // Claude citing passages that were never retrieved -> insufficient evidence, nothing fabricated is shown.
  m.ai.setAiClientForTests({ beta: { messages: { parse: async () => ({ stop_reason: 'end_turn', parsed_output: { title: 'Pothole', description: 'Pothole.', category_id: roads, priority: 'medium',
    location_text: null, district_id: null, details: [], missing_information: [], clarifying_questions: [], detected_language: 'en', user_language_summary: null,
    technical_guidance: 'Per IRC page 99, fill with concrete.', guidance_sources: ['kb_424242'] } }) } } });
  geminiError = errors.auth;
  const fake = (await c.post('/complaints/draft', { text, language: 'en' })).data;
  assert.equal(fake.analysis.guidance.status, 'INSUFFICIENT_EVIDENCE');
  assert.equal(fake.analysis.guidance.text, 'Insufficient supporting information in the current knowledge base.');
  assert.deepEqual(fake.analysis.guidance.sources, []);
  geminiError = null;
  m.ai.setAiClientForTests(null);

  // Unclear photograph -> UNCLEAR, better photo requested, manual review.
  vision = { is_road_scene: false, damage_category: 'unknown', explanation: 'Blurred image', severity: 'not_assessable', severity_basis: 'blurred', image_quality: 'poor', confidence: 0.2, other_visible_issues: [] };
  const v = await c.post('/complaints/analyze-image', (() => { const f = new FormData(); f.append('image', new Blob([Buffer.concat([PNG, Buffer.from('blur')])]), 'b.png'); return f; })());
  assert.equal(v.data.result.needs_better_photo, true);
  draftReply = draftFor({ title: 'Something on the road', category_id: roads });
  const unclear = (await c.post('/complaints/draft', { text: 'Something is wrong with the road here', language: 'en', analysis_id: v.data.analysis_id, road_type: 'municipal_road' })).data;
  assert.equal(unclear.analysis.rules.issue_type, 'UNCLEAR');
  assert.equal(unclear.analysis.rules.manual_review, true);
  assert.ok(unclear.analysis.rules.review_reasons.some((x) => /better photograph|clearer photograph/.test(x)));
  // A client cannot inject its own vision verdict: an unknown analysis id is ignored.
  const forged = (await c.post('/complaints/draft', { text: 'Something is wrong with the road here', language: 'en', analysis_id: 'f'.repeat(64) })).data;
  assert.equal(forged.analysis.image_analysis.status, 'NO_PHOTO');

  // RAG database unavailable -> UNAVAILABLE, no evidence invented, drafting still succeeds.
  m.db.db.exec('ALTER TABLE kb_chunks RENAME TO kb_chunks_off');
  draftReply = draftFor({ title: 'Pothole near bus stand', category_id: roads, damage: 'pothole' });
  const down = await c.post('/complaints/draft', { text, language: 'en', road_type: 'municipal_road' });
  m.db.db.exec('ALTER TABLE kb_chunks_off RENAME TO kb_chunks');
  assert.equal(down.status, 200);
  assert.equal(down.data.analysis.rag.retrieval_status, 'UNAVAILABLE');
  assert.equal(down.data.analysis.guidance.status, 'INSUFFICIENT_EVIDENCE');
  m.gemini.setGeminiForTests(null);
  process.env.GEMINI_API_KEY = '';
});

test('resolution verification: citizen sees resolution and can reopen (Still Broken); history preserved', async () => {
  const c = await register();
  const roads = (await c.get('/meta')).data.categories.find((x) => x.slug === 'roads-and-potholes');
  const sub = await c.post('/complaints', form({ title: 'Pothole at the corner', description: 'Pothole at the corner of 3rd cross, getting deeper.', category_id: roads.id, address: '3rd cross' }));
  const code = sub.data.code;
  const admin = await login('admin@civitrace.demo', 'Admin@2026');
  assert.equal((await admin.post(`/complaints/${code}/assign`, { department_id: roads.default_department_id })).status, 200);
  assert.equal((await admin.post(`/complaints/${code}/status`, { status: 'in_progress' })).status, 200);
  assert.equal((await admin.post(`/complaints/${code}/status`, { status: 'resolved', message: 'Patched' })).status, 200);
  assert.equal((await c.get(`/complaints/${code}`)).data.status, 'resolved');
  const again = await c.post(`/complaints/${code}/confirm`, { note: 'Water still collects, patch broke' });
  assert.equal(again.status, 200);
  const det = (await c.get(`/complaints/${code}`)).data;
  assert.equal(det.status, 'in_progress'); assert.equal(det.reopened_count, 1); assert.equal(det.resolved_at, null);
  assert.ok(det.events.some((e) => e.to_status === 'resolved') && det.events.some((e) => e.from_status === 'resolved' && /still broken/.test(e.message)), 'resolution + reopen history kept');
  // Resolved again, reopened again: allowed each time.
  await admin.post(`/complaints/${code}/status`, { status: 'resolved', message: 'Re-patched' });
  assert.equal((await c.post(`/complaints/${code}/confirm`, {})).status, 200);
  assert.equal((await c.get(`/complaints/${code}`)).data.reopened_count, 2);
  // Another citizen cannot reopen someone else's complaint (they can only add a confirmation).
  await admin.post(`/complaints/${code}/status`, { status: 'resolved', message: 'Done' });
  const stranger = await register();
  await stranger.post(`/complaints/${code}/confirm`, {});
  assert.equal((await admin.get(`/complaints/${code}`)).data.status, 'resolved');
});

test('indexing pipeline: OCR for scanned pages, per-page records, daily vs per-minute quota, retry embeddings', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const admin = await login('admin@civitrace.demo', 'Admin@2026');
  // A real "scanned" PDF: an image of text (no text layer), made with Pillow.
  const scanned = path.join(dir, 'scanned.pdf');
  try {
    execFileSync(process.env.PYTHON || 'python', ['-I', '-c', `
from PIL import Image, ImageDraw, ImageFont
img = Image.new('L', (1700, 600), 255); d = ImageDraw.Draw(img)
try: f = ImageFont.truetype('arial.ttf', 44)
except Exception: f = ImageFont.load_default()
for i, line in enumerate(['Pothole patching procedure for bituminous roads.', 'Cut the damaged area, clean it and apply tack coat.', 'Fill with premix and compact the patch thoroughly.']):
    d.text((60, 80 + i * 120), line, fill=0, font=f)
img.save(r'${scanned}', 'PDF', resolution=150)`]);
  } catch { t.skip('Pillow not available'); return; }
  const tess = fs.existsSync('C:/Program Files/Tesseract-OCR/tesseract.exe') || /tesseract/i.test(process.env.TESSERACT_CMD || '') ? 'True' : 'False';

  const up = await admin.post('/admin/kb/documents', (() => { const f = form({ title: 'Scanned maintenance note' }); f.append('file', new Blob([fs.readFileSync(scanned)]), 'scanned.pdf'); return f; })());
  assert.equal(up.status, 202);
  await m.kb.ingestionIdle();
  const doc = (await admin.get('/admin/kb/documents')).data.documents.find((d) => d.title === 'Scanned maintenance note');
  const pages = (await admin.get(`/admin/kb/documents/${doc.id}/pages`)).data;
  assert.equal(pages.length, 1);
  if (tess === 'True') {
    assert.equal(pages[0].method, 'ocr', JSON.stringify(pages[0])); assert.ok(pages[0].ocr_confidence >= 55);
    assert.equal(doc.ocr_pages, 1); assert.equal(doc.failed_pages, 0); assert.equal(doc.display_state, 'INDEXED');
    assert.match((await admin.get(`/admin/kb/documents/${doc.id}/pages?page=1`)).data.text, /premix/i);
    const hit = (await admin.get('/admin/kb/search?q=premix%20compact%20patch')).data.retrieved_documents.find((x) => x.document_title === 'Scanned maintenance note');
    assert.ok(hit && hit.page_number === 1, 'OCR text is searchable with its page number');
  } else {
    assert.equal(pages[0].method, 'none'); assert.match(pages[0].error, /OCR unavailable/); assert.equal(doc.display_state, 'FAILED');
  }

  // Embeddings: a DAILY quota stops at once (no pointless retries); a per-minute limit is retried and completes.
  const text = makePdf([['Shoulder repair. Fill eroded shoulders with gravel and compact to the edge.', 'Inspect after the monsoon.'], ['Drain cleaning before the rains keeps water off the carriageway.', 'Remove silt from side drains.']]);
  let calls = 0;
  m.gemini.setEmbedForTests(async () => { calls++; throw Object.assign(new m.gemini.AiUnavailable('quota', 'quota'), { quotaScope: 'day' }); });
  await admin.post('/admin/kb/documents', (() => { const f = form({ title: 'Quota test note' }); f.append('file', new Blob([text]), 'quota.pdf'); return f; })());
  await m.kb.ingestionIdle();
  let q = (await admin.get('/admin/kb/documents')).data.documents.find((d) => d.title === 'Quota test note');
  assert.equal(calls, 1, 'daily quota: no retries'); assert.equal(q.display_state, 'REQUIRES_REVIEW'); assert.equal(q.pending_embeddings, 2);
  assert.match(q.embedding_error, /Daily embedding quota/);
  let n = 0;
  m.gemini.setEmbedForTests(async (texts) => { if (n++ === 0) throw Object.assign(new m.gemini.AiUnavailable('rate', 'quota'), { quotaScope: 'minute', retryAfterMs: 1 }); return fakeEmbed(texts); });
  assert.equal((await admin.post(`/admin/kb/documents/${q.id}/retry-embeddings`, {})).status, 202);
  await m.kb.ingestionIdle();
  q = (await admin.get('/admin/kb/documents')).data.documents.find((d) => d.id === q.id);
  assert.equal(n, 2, 'per-minute limit retried once'); assert.equal(q.display_state, 'INDEXED'); assert.equal(q.embedded_count, 2); assert.equal(q.embedding_error, null);
  m.gemini.setEmbedForTests(fakeEmbed);
});

test('indexing lease: a document being processed by another process is not processed twice; stalled jobs resume', async () => {
  const admin = await login('admin@civitrace.demo', 'Admin@2026');
  const doc = (await admin.get('/admin/kb/documents')).data.documents.find((d) => d.title === 'Quota test note');
  const set = (status, updatedAt) => m.db.db.prepare('UPDATE kb_documents SET status = ?, stage = ?, updated_at = ? WHERE id = ?').run(status, 'extracting', updatedAt, doc.id);
  // Another process is actively extracting it (fresh heartbeat): our re-index must not start a second extraction.
  set('processing', new Date().toISOString());
  await admin.post(`/admin/kb/documents/${doc.id}/reindex`, {});
  await m.kb.ingestionIdle();
  assert.equal(m.db.db.prepare('SELECT stage FROM kb_documents WHERE id = ?').get(doc.id).stage, 'extracting', 'left to the other process');
  assert.equal(m.kb.resumeIngestion(), 0, 'startup does not resume a live job');
  // The other process died (no progress for > 10 minutes): startup resumes and finishes it.
  set('processing', new Date(Date.now() - 11 * 60e3).toISOString());
  assert.equal(m.kb.resumeIngestion(), 1);
  await m.kb.ingestionIdle();
  const after = (await admin.get('/admin/kb/documents')).data.documents.find((d) => d.id === doc.id);
  assert.equal(after.display_state, 'INDEXED');
});
