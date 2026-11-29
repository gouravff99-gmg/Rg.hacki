import { config } from './config.js';
import { createApp } from './app.js';
import { seed, removeDemoComplaints, ensureDemoWorkers } from './seed.js';
import { aiEngine } from './services/ai.js';
import { buildCivicIndex, datasetAvailable } from './services/rag.js';
import { kbStats, resumeIngestion } from './services/knowledge.js';
import { startEscalationSweep } from './services/escalation.js';

if (seed()) console.log('[civitrace] Seeded departments, categories, SLA policies and demo accounts');
const workers = ensureDemoWorkers();
if (workers) console.log(`[civitrace] Added ${workers} demo Roads Department field workers (WORK-1001..1004)`);
const cleaned = removeDemoComplaints();
if (cleaned.complaints) console.log(`[civitrace] Removed ${cleaned.complaints} seeded demo complaints and ${cleaned.notifications} related notifications`);
const engine = aiEngine();
console.log(`[civitrace] AI drafting: ${engine === 'gemini' ? 'Gemini (+ RAG)' : engine === 'claude' ? 'Claude' : 'local rule-based — add GEMINI_API_KEY to backend/.env to enable Gemini'}`);
console.log(`[civitrace] RAG: ${buildCivicIndex()} civic knowledge docs; road-damage dataset index ${datasetAvailable() ? 'found' : 'not found (run backend/scripts/dataset)'}`);
const kbs = kbStats();
console.log(`[civitrace] Knowledge base: ${kbs.documents} documents (${kbs.indexed || 0} indexed), ${kbs.chunks} chunks, ${kbs.embedded} embedded${kbs.documents ? '' : ' — run npm run kb:ingest'}`);
const resumed = resumeIngestion();
if (resumed) console.log(`[civitrace] Resuming ingestion of ${resumed} document(s) in the background`);

startEscalationSweep(); // overdue escalation (Rule Engine), every few minutes

createApp().listen(config.port, () => console.log(`[civitrace] API listening on http://localhost:${config.port}`));
