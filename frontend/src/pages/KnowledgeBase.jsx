import { useMemo, useState } from 'react';
import { BookOpen, FolderInput, RefreshCw, Search, Trash2, Upload, Activity, KeyRound, PlugZap, HeartPulse, RotateCcw, CheckCircle2, XCircle, AlertTriangle, MinusCircle } from 'lucide-react';
import { useApi } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { ago } from '../lib/format.js';
import { Button, Confirm, Empty, Field, Modal, Skeleton, useToast } from '../components/ui.jsx';

import { t } from '../lib/i18n.jsx';
const STATE_LABEL = { UPLOADED: 'Uploaded', EXTRACTING: 'Extracting (incl. OCR)', CHUNKING: 'Chunking', EMBEDDING: 'Embedding', INDEXED: 'Indexed',
  OCR_REQUIRED: 'OCR required', PARTIALLY_INDEXED: 'Partially indexed', REQUIRES_REVIEW: 'Requires review', FAILED: 'Failed' };
const METHOD_LABEL = { text: 'Text layer', ocr: 'OCR', none: 'Unreadable' };

/** Per-page extraction results: how each page was read, OCR confidence, and why a page could not be read. */
function Pages({ doc, onClose }) {
  const [failedOnly, setFailedOnly] = useState(false);
  const [open, setOpen] = useState(null);
  const { data } = useApi(doc ? `/admin/kb/documents/${doc.id}/pages${failedOnly ? '?failed=1' : ''}` : null);
  const page = useApi(doc && open ? `/admin/kb/documents/${doc.id}/pages?page=${open}` : null);
  return (
    <Modal open={!!doc} onClose={onClose} wide title={doc?.title || ''} description={doc ? `${doc.page_count} ${t('pages')} · ${doc.ocr_pages} ${t('read with OCR')} · ${doc.failed_pages} ${t('unreadable')}` : undefined}>
      {doc?.ocr && <p className="small muted">{t('OCR')}: {doc.ocr.engine || t('not available')}{doc.ocr.languages?.length ? ` (${doc.ocr.languages.join(', ')})` : ''}{doc.ocr.missing_languages?.length ? ` · ${t('missing language models')}: ${doc.ocr.missing_languages.join(', ')}` : ''} · {t('renderer')}: {doc.ocr.renderer || '—'}</p>}
      <label className="check small"><input type="checkbox" checked={failedOnly} onChange={(e) => setFailedOnly(e.target.checked)} />{t('Show only unreadable pages')}</label>
      {!data ? <Skeleton h={160} /> : (
        <div className="kb-table-wrap" style={{ maxHeight: 420, overflow: 'auto' }}>
          <table className="kb-table">
            <thead><tr><th>{t('Page')}</th><th>{t('Read by')}</th><th>{t('Characters')}</th><th>{t('OCR confidence')}</th><th>{t('Problem')}</th><th /></tr></thead>
            <tbody>{data.map((pg) => (
              <tr key={pg.page}>
                <td>{pg.page}</td>
                <td><span className={`badge ${pg.method === 'none' ? 'badge-warn' : 'badge-outline'}`}>{t(METHOD_LABEL[pg.method])}</span></td>
                <td>{pg.chars}</td><td>{pg.ocr_confidence ?? '—'}</td>
                <td className="small" style={{ color: 'var(--warn)' }}>{pg.error || ''}</td>
                <td><Button size="sm" variant="ghost" disabled={!pg.chars} onClick={() => setOpen(open === pg.page ? null : pg.page)}>{open === pg.page ? t('Hide') : t('Text')}</Button></td>
              </tr>
            ))}</tbody>
          </table>
          {!data.length && <p className="small muted">{t('No pages to show.')}</p>}
        </div>
      )}
      {open && <div className="stack-sm" style={{ marginTop: 10 }}><b className="small">{t('Extracted text')} · {t('page')} {open}</b><blockquote className="small" style={{ whiteSpace: 'pre-wrap', maxHeight: 260, overflow: 'auto', margin: 0, padding: 10, background: 'var(--surface-sunk)' }}>{page.data?.text || '…'}</blockquote></div>}
    </Modal>
  );
}
// Connection states from the live provider test (backend aiConfig.classifyError).
const CONN = {
  connected: ['Connected', 'ok'], invalid_key: ['Invalid API Key', 'bad'], quota_exceeded: ['Quota Exceeded', 'bad'], rate_limited: ['Rate Limited', 'warn'],
  model_unavailable: ['Model Unavailable', 'bad'], network_error: ['Network Error', 'warn'], configuration_missing: ['Configuration Missing', 'warn'], unknown_error: ['Unknown Error', 'bad'],
};
const TONE_ICON = { ok: CheckCircle2, bad: XCircle, warn: AlertTriangle, none: MinusCircle };
function Tone({ tone, children }) {
  const I = TONE_ICON[tone] || MinusCircle;
  return <span className={`tone tone-${tone}`}><I size={14} aria-hidden />{children}</span>;
}

/** One provider: masked key, model, update form, and the live "Test API Connection" result. */
function ProviderConfig({ p, onSaved }) {
  const toast = useToast();
  const [key, setKey] = useState('');
  const [model, setModel] = useState(p.model || '');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState(p.last_test);
  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const r = await api.put(`/admin/ai-config/${p.provider}`, { api_key: key, model });
      setKey('');
      toast.success(r.changed.length ? t('Configuration saved') : t('Nothing changed'), r.kb_requeued ? t('{n} knowledge base documents queued for embedding with the new key.', { n: r.kb_requeued }) : undefined);
      setTest(null); onSaved();
    } catch (x) { toast.error(t('Could not save'), x.message); } finally { setSaving(false); }
  };
  const run = async () => {
    setTesting(true);
    try { setTest(await api.post(`/admin/ai-config/${p.provider}/test`)); } catch (x) { toast.error(t('Test failed to run'), x.message); } finally { setTesting(false); }
  };
  const [label, tone] = test ? CONN[test.state] || CONN.unknown_error : [null, 'none'];
  return (
    <div className="card card-pad stack-sm">
      <div className="row wrap" style={{ gap: 8 }}><KeyRound size={16} aria-hidden /><b>{p.name}</b><span className="spacer" />{p.key_configured ? <code className="small">{p.key_masked}</code> : <Tone tone="warn">{t('No key configured')}</Tone>}</div>
      <div className="small muted">{t('Model')}: <b>{p.model || t('automatic')}</b>{p.model_mode ? ` · ${p.model_mode}` : ''}{p.embedding_model ? ` · ${t('Embeddings')}: ${p.embedding_model}` : ''}</div>
      <div className="small muted">{t('Stored in')} {p.source}{p.changed ? ` · ${t('changed')} ${ago(p.changed.saved_at)}` : ''}</div>
      <div className="conn-panel" aria-live="polite">
        {testing ? <span className="row small" style={{ gap: 8 }}><span className="spin-sm" aria-hidden />{t('Contacting the provider…')}</span>
          : test ? (
            <dl className="conn-grid">
              <div><dt>{t('Status')}</dt><dd><Tone tone={tone}>{t(label)}</Tone></dd></div>
              <div><dt>{t('Model')}</dt><dd>{test.model || '—'}</dd></div>
              <div><dt>{t('Response time')}</dt><dd>{test.response_ms != null ? `${test.response_ms} ms` : '—'}</dd></div>
              <div><dt>{t('Last tested')}</dt><dd>{new Date(test.tested_at).toLocaleString()}</dd></div>
              {test.state !== 'connected' && <div className="span-all"><dt>{t('What this means')}</dt><dd className="small">{t(test.explanation)}{test.message ? <span className="muted"> · {test.message}</span> : null}</dd></div>}
            </dl>
          ) : <span className="small muted">{t('Not tested yet. The test sends one tiny request (1 output token) to the provider.')}</span>}
      </div>
      <div className="row wrap" style={{ gap: 8 }}>
        <Button icon={PlugZap} variant="primary" loading={testing} onClick={run}>{test ? t('Retry Test') : t('Test API Connection')}</Button>
      </div>
      <details>
        <summary className="small">{t('Update key or model')}</summary>
        <form className="stack-sm" style={{ marginTop: 8 }} onSubmit={save} autoComplete="off">
          <Field label={t('New API key')} htmlFor={`k-${p.provider}`} hint={t('Leave empty to keep the current key. The key is stored only on the server and is never shown again.')}>
            <input id={`k-${p.provider}`} className="input" type="password" autoComplete="new-password" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
          </Field>
          <Field label={t('Model')} htmlFor={`m-${p.provider}`} hint={p.provider === 'gemini' ? t('Leave empty to pick the newest available flash model automatically.') : undefined}>
            <input id={`m-${p.provider}`} className="input" value={model} onChange={(e) => setModel(e.target.value)} spellCheck={false} />
          </Field>
          <Button type="submit" loading={saving}>{t('Save configuration')}</Button>
        </form>
      </details>
    </div>
  );
}

const HEALTH_ROWS = [['database', 'Database'], ['documents', 'Documents'], ['extraction', 'Text extraction'], ['index', 'Search index'], ['embeddings', 'Embeddings'], ['retrieval', 'Retrieval'], ['ai_provider', 'AI provider']];
const HEALTH_TONE = { connected: 'ok', available: 'ok', working: 'ok', healthy: 'ok', empty: 'warn', degraded: 'warn', not_configured: 'warn', not_checked: 'none', failed: 'bad' };
const HEALTH_LABEL = { connected: 'Connected', available: 'Available', working: 'Working', healthy: 'Healthy', empty: 'Empty', degraded: 'Degraded', not_configured: 'Not configured', not_checked: 'Not checked', failed: 'Failed' };
function Health({ h }) {
  if (!h) return <p className="small muted">{t('No health check has been run yet.')}</p>;
  return (
    <div className="stack-sm">
      <div className="row wrap" style={{ gap: 8 }}><b>{t('Overall')}</b><Tone tone={HEALTH_TONE[h.overall]}>{t(HEALTH_LABEL[h.overall])}</Tone><span className="small muted">{new Date(h.checked_at).toLocaleString()}</span></div>
      <table className="kb-table"><tbody>
        {HEALTH_ROWS.map(([k, l]) => { const c = h.checks[k] || {}; return (
          <tr key={k}><td><b>{t(l)}</b></td><td><Tone tone={HEALTH_TONE[c.status] || 'none'}>{t(HEALTH_LABEL[c.status] || c.status || '—')}</Tone></td>
            <td className="small">{c.detail}{c.error ? <div style={{ color: 'var(--critical)' }}>{c.error}</div> : null}</td><td className="small muted">{c.ms != null ? `${c.ms} ms` : ''}</td></tr>
        ); })}
      </tbody></table>
    </div>
  );
}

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
      {p.paused && <div className="small" style={{ color: 'var(--warn)' }}>{t('Paused until')} {new Date(p.paused.until).toLocaleTimeString()}: {p.paused.reason}</div>}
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
  const cfg = useApi('/admin/ai-config');
  const lastHealth = useApi('/admin/kb/health');
  const [health, setHealth] = useState(undefined);
  const [docQ, setDocQ] = useState('');
  const [docState, setDocState] = useState('');
  const [q, setQ] = useState('pothole patching repair');
  const [roadType, setRoadType] = useState('unknown');
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState('');
  const [view, setView] = useState(null);
  const [pagesOf, setPagesOf] = useState(null);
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
  const h = health === undefined ? lastHealth.data : health;
  const shown = useMemo(() => (docs.data?.documents || []).filter((d) => (!docState || d.display_state === docState)
    && (!docQ || `${d.title} ${d.organization || ''} ${d.file_name || ''}`.toLowerCase().includes(docQ.toLowerCase()))), [docs.data, docQ, docState]);
  const busyDoc = (docs.data?.documents || []).some((d) => ['UPLOADED', 'EXTRACTING', 'CHUNKING', 'EMBEDDING'].includes(d.display_state));

  return (
    <>
      <div className="page-head">
        <div><h1>{t('Knowledge base & AI')}</h1><p>{t('Road-sector documents used for retrieval (RAG), and the health of each AI provider. Retrieved passages are quoted from these documents with their real page numbers.')}</p></div>
        <span className="spacer" />
        <Button icon={Activity} loading={busy === 'check'} onClick={() => act('check', async () => status.setData(await api.get('/admin/ai-status?check=1')))}>{t('Live check Gemini')}</Button>
      </div>

      <section className="stack" style={{ marginBottom: 20 }} aria-labelledby="api-cfg">
        <div className="eyebrow" id="api-cfg">{t('API configuration')}</div>
        {!cfg.data ? <Skeleton h={160} /> : (
          <div className="cfg-grid">
            {Object.values(cfg.data.providers).map((p) => <ProviderConfig key={p.provider} p={p} onSaved={() => { cfg.reload(true); status.reload(true); docs.reload(true); }} />)}
          </div>
        )}
      </section>

      <section className="card" style={{ marginBottom: 20 }} aria-labelledby="kb-health">
        <div className="card-head"><h3 id="kb-health"><HeartPulse size={16} aria-hidden style={{ verticalAlign: -3 }} /> {t('Knowledge base health')}</h3><span className="spacer" />
          <Button icon={HeartPulse} loading={busy === 'health'} onClick={() => act('health', async () => setHealth(await api.post('/admin/kb/health')))}>{t('Check Knowledge Base Health')}</Button></div>
        <div className="card-body">{busy === 'health' ? <span className="row small" style={{ gap: 8 }}><span className="spin-sm" aria-hidden />{t('Running a test query against the knowledge base…')}</span> : <Health h={h} />}</div>
      </section>

      <section className="stack" style={{ marginBottom: 20 }}>
        <div className="eyebrow">AI providers {s && <span className="muted">· active: {s.engine}</span>}</div>
        {!s ? <Skeleton h={100} /> : (
          <div className="provider-grid">
            <Provider title={t('Primary')} p={s.primary} />
            <Provider title={t('Secondary')} p={s.secondary} />
            <Provider title={t('Final fallback')} p={s.final_fallback} />
            <div className="card card-pad stack-sm"><b>{t('Embeddings')}</b><div className="small">{s.embeddings.model} · {s.embeddings.dim} dims</div><div className="small muted">{s.embeddings.configured ? 'Configured' : 'Not configured: keyword search only'}. Independent of the chat model, so switching providers needs no re-embedding.</div></div>
          </div>
        )}
      </section>

      <section className="card" style={{ marginBottom: 20 }}>
        <div className="card-head"><h3>{t('Documents')}</h3><span className="spacer" />
          <span className="small muted">{t('Updated')} {docs.data ? new Date(docs.data.generated_at || Date.now()).toLocaleTimeString() : '—'}{busyDoc ? ` · ${t('processing: refreshing every 5 s')}` : ''}</span>
          <Button size="sm" icon={RefreshCw} loading={busy === 'refresh'} onClick={() => act('refresh', async () => { await Promise.all([docs.reload(true), status.reload(true)]); })}>{t('Refresh')}</Button>
          <Button size="sm" icon={RotateCcw} loading={busy === 'retryall'} disabled={!stats || (!stats.pending_embeddings && !stats.failed)} onClick={() => act('retryall', async () => { const r = await api.post('/admin/kb/retry-failed'); toast.success(t('{n} documents queued for retry', { n: r.queued })); })}>{t('Retry failed processing')}</Button>
          <Button size="sm" icon={FolderInput} loading={busy === 'rg'} disabled={docs.data && !docs.data.rg_folder_found} onClick={() => act('rg', () => api.post('/admin/kb/import-rg'), 'Import from rg folder queued')}>{t('Import rg folder')}</Button>
        </div>
        {stats && (
          <div className="kb-stats">
            {[['Total documents', stats.documents], ['Extracted documents', stats.extracted_documents], ['Total chunks', stats.chunks], ['Indexed chunks', stats.indexed_chunks],
              ['Failed chunks', stats.failed_chunks], ['Pending chunks', stats.pending_chunks], ['OCR-required pages', stats.ocr_required_pages],
              ['Last successful sync', stats.last_sync ? new Date(stats.last_sync).toLocaleString() : '—']].map(([l, v]) => <div key={l}><span className="small muted">{t(l)}</span><b>{v ?? 0}</b></div>)}
          </div>
        )}
        <div className="row wrap" style={{ gap: 8, padding: '0 16px 12px' }}>
          <div className="search-inline"><Search size={16} aria-hidden /><input className="input input-sm" value={docQ} onChange={(e) => setDocQ(e.target.value)} placeholder={t('Search documents')} aria-label={t('Search documents')} /></div>
          <select className="select select-sm" style={{ maxWidth: 220 }} value={docState} onChange={(e) => setDocState(e.target.value)} aria-label={t('Filter by status')}>
            <option value="">{t('All statuses')}</option>{Object.entries(STATE_LABEL).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}
          </select>
        </div>
        <div className="card-body kb-table-wrap">
          {!docs.data ? <Skeleton h={160} /> : !docs.data.documents.length ? <Empty icon={BookOpen} title={t('No documents yet')}>{t('Import the Desktop “rg folder” or upload a road-sector PDF.')}</Empty> : (
            <table className="kb-table">
              <thead><tr><th>{t('Document')}</th><th>{t('Road type')}</th><th>{t('Status')}</th><th>{t('Pages')}</th><th>{t('Chunks / embedded')}</th><th /></tr></thead>
              <tbody>
                {!shown.length && <tr><td colSpan={6} className="small muted">{t('No documents match the filter.')}</td></tr>}
                {shown.map((d) => (
                  <tr key={d.id} style={d.active ? undefined : { opacity: 0.55 }}>
                    <td><b>{d.title}</b><div className="small muted">{[d.organization, d.published, `v${d.version}`, d.active ? null : 'superseded', d.file_name].filter(Boolean).join(' · ')}</div>
                      {d.error && <div className="small" style={{ color: d.status === 'failed' ? 'var(--critical)' : 'var(--warn)' }}>{d.error}</div>}
                      {d.embedding_error && <div className="small" style={{ color: 'var(--warn)' }}>{t('Embeddings')}: {d.embedding_error}</div>}</td>
                    <td className="small">{ROAD[d.road_type]}</td>
                    <td><span className={`badge ${d.display_state === 'INDEXED' ? 'badge-outline' : 'badge-warn'}`}>{t(STATE_LABEL[d.display_state] || d.display_state)}</span>
                      {d.updated_at && <div className="small muted">{ago(d.updated_at)}</div>}</td>
                    <td className="small">{d.page_count ?? '–'}
                      {(d.ocr_pages > 0 || d.failed_pages > 0) && <div className="muted">{d.ocr_pages} {t('OCR')} · {d.failed_pages} {t('unreadable')}</div>}</td>
                    <td className="small" style={{ minWidth: 130 }}>{d.embedded_count} / {d.chunk_count}
                      <div className="kb-progress" role="progressbar" aria-valuenow={d.progress} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${d.progress}%` }} /></div>
                      {d.pending_embeddings > 0 && <div className="muted">{d.pending_embeddings} {t('pending')}</div>}</td>
                    <td><div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                      <Button size="sm" variant="ghost" disabled={!d.page_count} onClick={() => setPagesOf(d)}>{t('Pages')}</Button>
                      <Button size="sm" variant="ghost" disabled={!d.chunk_count} onClick={() => setView(d.id)}>{t('Chunks')}</Button>
                      {d.pending_embeddings > 0 && !['EMBEDDING', 'EXTRACTING', 'CHUNKING'].includes(d.display_state) && <Button size="sm" loading={busy === `em${d.id}`} onClick={() => act(`em${d.id}`, () => api.post(`/admin/kb/documents/${d.id}/retry-embeddings`), t('Retrying the missing embeddings'))}>{t('Retry embeddings')}</Button>}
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
      <Pages doc={pagesOf} onClose={() => setPagesOf(null)} />
      <Confirm open={!!del} onClose={() => setDel(null)} danger title={t('Remove this document?')} confirmLabel={t('Remove')} loading={busy === 'del'}
        onConfirm={() => act('del', async () => { await api.del(`/admin/kb/documents/${del.id}`); setDel(null); }, 'Document removed')}>
        “{del?.title}” and its chunks will no longer be used for retrieval. Complaints that already cite it keep their stored citation. The original file in the rg folder is not touched.
      </Confirm>
    </>
  );
}
