// Ingest the road-sector PDFs from the Desktop "rg folder" (or RG_FOLDER) into the knowledge base and print a report.
// Usage: npm run kb:ingest            (add --reembed to recompute embeddings for already-indexed documents)
import { seed } from '../../src/seed.js';
import { importFolder, rgFolder, ingestionIdle, listDocuments, kbStats, reindex, resumeIngestion } from '../../src/services/knowledge.js';

seed();
const dir = rgFolder();
if (!dir) { console.error('rg folder not found. Set RG_FOLDER=<path> in backend/.env'); process.exit(1); }
console.log(`Importing from ${dir}`);
for (const r of importFolder(dir)) console.log(`  ${r.result.padEnd(16)} ${r.file}`);
for (const d of listDocuments()) {
  if (d.active && (process.argv.includes('--reembed') || d.status === 'requires_review' || d.status === 'failed')) reindex(d.id, { reembed: process.argv.includes('--reembed') });
}
resumeIngestion(); // documents interrupted earlier (uploaded / processing)
await ingestionIdle();
console.log('\nStatus           Pages  TextPg  Chunks  Embedded  Title');
for (const d of listDocuments().filter((x) => x.active)) {
  console.log(`${d.status.padEnd(16)} ${String(d.page_count ?? '-').padStart(5)}  ${String(d.text_pages ?? '-').padStart(6)}  ${String(d.chunk_count).padStart(6)}  ${String(d.embedded_count).padStart(8)}  ${d.title}`);
  if (d.error) console.log(`                 note: ${d.error}`);
}
console.log('\nTotals:', kbStats());
