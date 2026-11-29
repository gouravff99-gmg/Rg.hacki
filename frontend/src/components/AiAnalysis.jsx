import { AlertTriangle, BookOpen, Cpu, Gavel, ScanSearch } from 'lucide-react';

import { t } from '../lib/i18n.jsx';
const ENGINE_LABEL = { gemini: 'Gemini analysis completed', claude: 'Claude fallback used', local: 'Rule-based fallback used' };
const GUIDANCE_LABEL = { GROUNDED: 'RAG evidence retrieved', INSUFFICIENT_EVIDENCE: 'Insufficient knowledge-base evidence', AI_UNAVAILABLE: 'AI guidance unavailable' };

/** Processing status chips: what actually ran, never what we hoped ran. */
export function AiStatusChips({ a }) {
  const chips = [
    ENGINE_LABEL[a.engine],
    a.image_analysis?.status === 'PENDING' && 'Image analysis pending',
    GUIDANCE_LABEL[a.guidance?.status],
    a.rag?.retrieval_status === 'UNAVAILABLE' && 'Knowledge base unavailable',
    a.rules?.manual_review && 'Manual review required',
  ].filter(Boolean);
  return <div className="row wrap" style={{ gap: 6 }}>{chips.map((c) => <span key={c} className={`badge ${/review|pending|Insufficient|unavailable/i.test(c) ? 'badge-warn' : 'badge-outline'}`}>{c}</span>)}</div>;
}

function Sources({ docs }) {
  return (
    <ul className="kb-sources">
      {docs.map((d) => (
        <li key={d.chunk_id}>
          <details>
            <summary><b>{d.document_title}</b> · page {d.page_number}{d.organization ? ` · ${d.organization}` : ''} <span className="muted small">({d.score_type === 'cosine' ? 'similarity' : 'keyword score'} {d.relevance_score})</span></summary>
            <blockquote className="small">{d.relevant_passage}</blockquote>
          </details>
        </li>
      ))}
    </ul>
  );
}

/** Full transparency panel. official = department/admin view (shows applied rules and provider errors). */
export function AiAnalysis({ a, official = false, compact = false }) {
  if (!a) return null;
  const r = a.rules || {};
  const img = a.image_analysis || {};
  return (
    <div className="stack-sm ai-analysis">
      <AiStatusChips a={a} />
      <p className="small muted" style={{ margin: 0 }}>{t('AI suggestions to help officials. They are not official government decisions; the department decides.')}</p>

      {img.status === 'COMPLETED' && (
        <div className="ai-block"><ScanSearch size={16} aria-hidden /><div>
          <b>{t('Photo:')}</b> {img.label}{img.visual_severity && img.visual_severity !== 'not_assessable' ? ` · visual severity ${img.visual_severity}` : ''}{img.image_quality ? ` · image ${img.image_quality}` : ''}
          {img.description && <div className="small">{img.description}</div>}
          <div className="small muted">{img.note}{img.model ? ` · ${img.model}` : ''}</div>
        </div></div>
      )}

      <div className="ai-block"><BookOpen size={16} aria-hidden /><div style={{ minWidth: 0, flex: 1 }}>
        <b>{t('Road-maintenance guidance')}</b>
        {a.guidance?.text ? <p className="small" style={{ margin: '4px 0' }}>{a.guidance.text}</p> : <p className="small muted" style={{ margin: '4px 0' }}>{t('No AI guidance (AI providers unavailable). Retrieved passages are shown as written.')}</p>}
        {a.guidance?.sources?.length > 0 && <><div className="small muted">{t('Cited sources:')}</div><Sources docs={a.guidance.sources} /></>}
        {!compact && a.rag?.retrieved_documents?.length > 0 && (
          <details><summary className="small muted">All retrieved passages ({a.rag.retrieved_documents.length}, {a.rag.mode} search{a.rag.road_filter ? `, road filter: ${a.rag.road_filter.join(', ')}` : ''})</summary><Sources docs={a.rag.retrieved_documents} /></details>
        )}
        {a.rag?.retrieval_status === 'NO_RELEVANT_RESULTS' && <div className="small muted">{t('No relevant passage in the indexed documents.')}</div>}
      </div></div>

      <div className="ai-block"><Gavel size={16} aria-hidden /><div>
        <b>{t('Rule engine')}</b> <span className="small muted">({r.is_demo_configuration ? 'demo configuration' : 'configured rules'})</span>
        <div className="small">Issue: {r.issue_type || 'not identified'} · Road: {r.road_type_label} · Department: {r.jurisdiction?.department_name || <b>{r.jurisdiction?.status === 'PENDING_JURISDICTION_REVIEW' ? 'Pending jurisdiction review' : 'Administrator decides'}</b>}</div>
        <div className="small">{t('Suggested priority:')} <b>{r.priority}</b> — {r.priority_basis?.join('; ')}</div>
        <div className="small muted">{r.sla?.label}: {r.sla?.hours} h</div>
        {r.escalation_policy_label && <div className="small muted">{r.escalation_policy_label}</div>}
        {official && r.applied_rules?.length > 0 && <details><summary className="small muted">{t('Applied rules')}</summary><ul className="small mono" style={{ margin: 0, paddingLeft: 18 }}>{r.applied_rules.map((x) => <li key={x}>{x}</li>)}</ul></details>}
      </div></div>

      {r.manual_review && <div className="notice"><AlertTriangle aria-hidden /><div><b>{t('Manual review required')}</b><ul className="small" style={{ margin: '4px 0 0', paddingLeft: 18 }}>{r.review_reasons.map((x) => <li key={x}>{x}</li>)}</ul></div></div>}

      {official && a.providers?.length > 0 && (
        <div className="ai-block"><Cpu size={16} aria-hidden /><div className="small">
          {a.providers.map((p, i) => <div key={i}>{p.provider}: {p.ok ? `ok${p.model ? ` (${p.model})` : ''}` : `failed${p.kind ? ` [${p.kind}]` : ''}${p.error ? ` — ${p.error}` : ''}`}</div>)}
        </div></div>
      )}
    </div>
  );
}
