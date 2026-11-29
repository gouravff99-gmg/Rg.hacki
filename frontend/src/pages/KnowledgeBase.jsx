import { useState } from 'react';
import { BookOpen, FolderInput, RefreshCw, Search, Trash2, Upload, Activity } from 'lucide-react';
import { useApi } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { ago } from '../lib/format.js';
import { Button, Confirm, Empty, Field, Modal, Skeleton, useToast } from '../components/ui.jsx';

import { t } from '../lib/i18n.jsx';
const STATUS_LABEL = { uploaded: 'Uploaded', processing: 'Processing', indexed: 'Indexed', failed: 'Failed', requires_review: 'Requires review' };
const ROAD = { all: 'All roads', national_highway: 'National Highway', state_road: 'State road', municipal_road: 'City / town road', rural_road: 'Rural road' };

function Provider({ title, p }) {
  if (!p) return null;
  return (
    <div className="card card-pad stack-sm">
      <div className="row"><b>{title}</b><span className="spacer" /><span className={`badge ${p.status === 'healthy' || p.status === 'always_available' ? 'badge-outline' : 'badge-warn'}`}>{(p.status || '').replace(/_/g, ' ')}</span></div>
      <div className="small">{p.name}{p.model ? ` · ${p.model}` : ''}</div>
      {'successes' in p && <div className="small muted">{p.successes} ok · {p.failures} failed · {p.quota_errors} quota · {p.fallbacks_to_next} fallbacks</div>}
      {p.last_success_at && <div className="small muted">Last success {ago(p.last_success_at)}</div>}
      {p.last_error && <div className="small" style={{ color: 'var(--critical)' }}>Last error ({p.last_error_kind}, {ago(p.last_error_at)}): {p.last_error}</div>}
      {p.live_check && <div className="small">{p.live_check.ok ? `Live check OK (${p.live_check.model})` : `Live check failed: ${p.live_check.message}`}</div>}
    </div>
  );
}

function Chunks({ id, onClose }) {
  const [page, setPage] = useState('');
  const { data } = useApi(id ? `/admin/kb/documents/${id}/chunks?limit=100${page ? `&page=${page}` : ''}` : null);
  return (
    <Modal open={!!id} onClose={onClose} wide title={data?.document?.title || 'Chunks'} description={data?.document ? `${data.document.chunk_count} chunks · ${data.document.embedded_count} embedded · ${data.document.page_count} pages` : undefined}>
      <div className="row" style={{ marginBottom: 8 }}>
        <input className="input input-sm" style={{ maxWidth: 140 }} type="number" min="1" placeholder={t('Page')} value={page} onChange={(e) => setPage(e.target.value)} aria-label={t('Filter by page')} />
        <span className="small muted">Showing up to 100 chunks{page ? ` on page ${page}` : ''}.</span>
      </div>
      {!data ? <Skeleton h={200} /> : (
        <ul className="kb-sources">
          {data.chunks.map((c) => <li key={c.id}><details><summary>Page {c.page} · chunk {c.seq + 1} {c.embedded ? '' : <span className="badge badge-warn">{t('no embedding')}</span>}</summary><blockquote className="small">{c.text}</blockquote></details></li>)}
          {!data.chunks.length && <li className="small muted">{t('No chunks.')}</li>}
        </ul>
      )}
    </Modal>
  );
}

export default function KnowledgeBase() {
  const toast = useToast();
  const docs = useApi('/admin/kb/documents', { interval: 5000 });
  const status = useApi('/admin/ai-status', { interval: 15000 });
  const [q, setQ] = useState('pothole patching repair');
  const [roadType, setRoadType] = useState('unknown');
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState('');
  const [view, setView] = useState(null);
  const [del, setDel] = useState(null);
  const [upload, setUpload] = useState({ title: '', organization: '', published: '', road_type: 'all', file: null });

  const act = async (key, fn, ok) => {
    setBusy(key);
    try { await fn(); if (ok) toast.success(ok); docs.reload(true); } catch (x) { toast.error(t('Action failed'), x.message); } finally { setBusy(''); }
  };
  const search = () => act('search', async () => setResults(await api.get(`/admin/kb/search?q=${encodeURIComponent(q)}&road_type=${roadType}&k=5`)));
  const send = (e) => {
    e.preventDefault();
    if (!upload.file || upload.title.trim().length < 3) { toast.error(t('Add a PDF and a title')); return; }
    const fd = new FormData();
    for (const k of ['title', 'organization', 'published', 'road_type']) if (upload[k]) fd.append(k, upload[k]);
    fd.append('file', upload.file);
    act('upload', async () => { const r = await api.upload('/admin/kb/documents', fd); if (r.duplicate) toast.success(t('Already in the knowledge base'), t('Identical file; nothing re-indexed.')); setUpload({ title: '', organization: '', published: '', road_type: 'all', file: null }); }, 'Upload received; indexing runs in the background');
  };
  const s = status.data;
  const stats = docs.data?.stats;

  return (
    <>
      <div className="page-head">
        <div><h1>{t('Knowledge base & AI')}</h1><p>{t('Road-sector documents used for retrieval (RAG), and the health of each AI provider. Retrieved passages are quoted from these documents with their real page numbers.')}</p></div>
        <span className="spacer" />
        <Button icon={Activity} loading={busy === 'check'} onClick={() => act('check', async () => status.setData(await api.get('/admin/ai-status?check=1')))}>{t('Live check Gemini')}</Button>
      </div>

      <section className="stack" style={{ marginBottom: 20 }}>
        <div className="eyebrow">AI providers {s && <span className="muted">· active: {s.engine}</span>}</div>
        {!s ? <Skeleton h={100} /> : (
          <div className="provider-grid">
            <Provider title={t('Primary')} p={s.primary} />
            <Provider title={t('Secondary')} p={{ ...s.secondary, name: `${s.secondary.name} (text only; image analysis stays pending)` }} />
            <Provider title={t('Final fallback')} p={s.final_fallback} />
            <div className="card card-pad stack-sm"><b>{t('Embeddings')}</b><div className="small">{s.embeddings.model} · {s.embeddings.dim} dims</div><div className="small muted">{s.embeddings.configured ? 'Configured' : 'Not configured: keyword search only'}. Independent of the chat model, so switching providers needs no re-embedding.</div></div>
          </div>
        )}
      </section>

      <section className="card" style={{ marginBottom: 20 }}>
        <div className="card-head"><h3>{t('Documents')}</h3><span className="spacer" />
          {stats && <span className="small muted">{stats.documents} active · {stats.indexed || 0} indexed · {stats.pages} pages · {stats.chunks} chunks · {stats.embedded} embedded</span>}
          <Button size="sm" icon={FolderInput} loading={busy === 'rg'} disabled={docs.data && !docs.data.rg_folder_found} onClick={() => act('rg', () => api.post('/admin/kb/import-rg'), 'Import from rg folder queued')}>{t('Import rg folder')}</Button>
        </div>
        <div className="card-body kb-table-wrap">
          {!docs.data ? <Skeleton h={160} /> : !docs.data.documents.length ? <Empty icon={BookOpen} title={t('No documents yet')}>{t('Import the Desktop “rg folder” or upload a road-sector PDF.')}</Empty> : (
            <table className="kb-table">
              <thead><tr><th>{t('Document')}</th><th>{t('Road type')}</th><th>{t('Status')}</th><th>{t('Pages')}</th><th>{t('Chunks / embedded')}</th><th /></tr></thead>
              <tbody>
                {docs.data.documents.map((d) => (
                  <tr key={d.id} style={d.active ? undefined : { opacity: 0.55 }}>
                    <td><b>{d.title}</b><div className="small muted">{[d.organization, d.published, `v${d.version}`, d.active ? null : 'superseded', d.file_name].filter(Boolean).join(' · ')}</div>
                      {d.error && <div className="small" style={{ color: d.status === 'failed' ? 'var(--critical)' : 'var(--warn)' }}>{d.error}</div>}</td>
                    <td className="small">{ROAD[d.road_type]}</td>
                    <td><span className={`badge ${d.status === 'indexed' ? 'badge-outline' : 'badge-warn'}`}>{STATUS_LABEL[d.status]}</span></td>
                    <td className="small">{d.page_count ?? '–'}{d.text_pages != null && d.text_pages !== d.page_count ? <div className="muted">{d.text_pages} with text</div> : null}</td>
                    <td className="small">{d.chunk_count} / {d.embedded_count}</td>
                    <td><div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                      <Button size="sm" variant="ghost" disabled={!d.chunk_count} onClick={() => setView(d.id)}>{t('Chunks')}</Button>
                      <Button size="sm" variant="ghost" icon={RefreshCw} loading={busy === `re${d.id}`} aria-label={t('Re-index')} onClick={() => act(`re${d.id}`, () => api.post(`/admin/kb/documents/${d.id}/reindex`), 'Re-indexing queued')} />
                      <Button size="sm" variant="ghost" icon={Trash2} aria-label={t('Remove')} onClick={() => setDel(d)} />
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 380px), 1fr))', gap: 20 }}>
        <section className="card">
          <div className="card-head"><h3>{t('Search the knowledge base')}</h3></div>
          <div className="card-body stack-sm">
            <div className="row wrap">
              <input className="input" style={{ flex: 1, minWidth: 180 }} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} aria-label={t('Search query')} />
              <select className="select" style={{ width: 'auto' }} value={roadType} onChange={(e) => setRoadType(e.target.value)} aria-label={t('Road type filter')}>
                <option value="unknown">{t('Unknown road (general codes only)')}</option><option value="municipal_road">{t('City / town road')}</option><option value="state_road">{t('State road')}</option><option value="national_highway">{t('National Highway')}</option><option value="rural_road">{t('Rural road')}</option>
              </select>
              <Button icon={Search} loading={busy === 'search'} onClick={search}>{t('Search')}</Button>
            </div>
            {results && <div className="small muted">{results.retrieval_status} · {results.mode || 'no'} search · filter: {results.road_filter?.join(', ')}</div>}
            {results?.retrieved_documents?.length > 0 && (
              <ul className="kb-sources">{results.retrieved_documents.map((d) => (
                <li key={d.chunk_id}><details open><summary><b>{d.document_title}</b> · page {d.page_number} · {d.score_type === 'cosine' ? 'similarity' : 'keyword'} {d.relevance_score}</summary><blockquote className="small">{d.relevant_passage}</blockquote></details></li>
              ))}</ul>
            )}
          </div>
        </section>

        <section className="card">
          <div className="card-head"><h3>{t('Upload a road-sector PDF')}</h3></div>
          <form className="card-body stack-sm" onSubmit={send}>
            <Field label={t('PDF file')} htmlFor="kbfile"><input id="kbfile" type="file" accept="application/pdf" onChange={(e) => setUpload({ ...upload, file: e.target.files[0] || null })} /></Field>
            <Field label={t('Title (as printed on the document)')} htmlFor="kbtitle"><input id="kbtitle" className="input" value={upload.title} onChange={(e) => setUpload({ ...upload, title: e.target.value })} /></Field>
            <div className="row wrap">
              <Field label={t('Issuing organisation')} htmlFor="kborg"><input id="kborg" className="input" value={upload.organization} onChange={(e) => setUpload({ ...upload, organization: e.target.value })} /></Field>
              <Field label={t('Published')} htmlFor="kbpub"><input id="kbpub" className="input" value={upload.published} onChange={(e) => setUpload({ ...upload, published: e.target.value })} placeholder={t('e.g. 2023')} /></Field>
            </div>
            <Field label={t('Applies to')} htmlFor="kbroad"><select id="kbroad" className="select" value={upload.road_type} onChange={(e) => setUpload({ ...upload, road_type: e.target.value })}>{Object.entries(ROAD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <p className="small muted">{t('A document shows Indexed only after every chunk is stored with an embedding. Uploading a file with the same name creates a new version; the old one stops being used.')}</p>
            <Button type="submit" variant="primary" icon={Upload} loading={busy === 'upload'}>{t('Upload and index')}</Button>
          </form>
        </section>
      </div>

      <Chunks id={view} onClose={() => setView(null)} />
      <Confirm open={!!del} onClose={() => setDel(null)} danger title={t('Remove this document?')} confirmLabel={t('Remove')} loading={busy === 'del'}
        onConfirm={() => act('del', async () => { await api.del(`/admin/kb/documents/${del.id}`); setDel(null); }, 'Document removed')}>
        “{del?.title}” and its chunks will no longer be used for retrieval. Complaints that already cite it keep their stored citation. The original file in the rg folder is not touched.
      </Confirm>
    </>
  );
}
