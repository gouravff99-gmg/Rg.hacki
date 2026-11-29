import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, X, CopyCheck, ArrowRight } from 'lucide-react';
import { useApi } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { ago } from '../lib/format.js';
import { Button, Empty, Skeleton, StatusBadge, useToast } from '../components/ui.jsx';

import { t } from '../lib/i18n.jsx';
export default function Duplicates() {
  const [status, setStatus] = useState('pending');
  const { data, reload } = useApi(`/admin/duplicates?status=${status}`);
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const act = async (id, action) => {
    setBusy(id + action);
    try { await api.post(`/admin/duplicates/${id}`, { action }); toast.success(action === 'confirm' ? 'Linked as duplicate' : 'Suggestion dismissed'); reload(true); }
    catch (x) { toast.error(t('Action failed'), x.message); } finally { setBusy(null); }
  };
  return (
    <>
      <div className="page-head">
        <div><h1>{t('Duplicate review')}</h1><p>{t('Suggestions from text similarity, category and distance. Nothing is merged or rejected without your decision.')}</p></div>
        <span className="spacer" />
        <select className="select select-sm" style={{ width: 'auto' }} value={status} onChange={(e) => setStatus(e.target.value)} aria-label={t('Suggestion status')}>
          <option value="pending">{t('Pending')}</option><option value="confirmed">{t('Confirmed')}</option><option value="dismissed">{t('Dismissed')}</option>
        </select>
      </div>
      {!data && <div className="stack"><Skeleton h={120} /><Skeleton h={120} /></div>}
      {data && !data.length && <div className="card"><Empty icon={CopyCheck} title={status === 'pending' ? 'No suggestions to review' : `No ${status} suggestions`}>{t('When a new complaint closely matches an existing one, it will appear here.')}</Empty></div>}
      <div className="stack stagger">
        {data?.map((d) => (
          <div className="card card-pad" key={d.id}>
            <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) auto minmax(0,1fr)', alignItems: 'center', gap: 20 }}>
              <div style={{ minWidth: 0 }}>
                <div className="eyebrow">New report · {ago(d.created_at)}</div>
                <Link to={`/app/complaints/${d.code}`} className="code-pill" style={{ display: 'inline-block', marginTop: 6 }}>{d.code}</Link>
                <div style={{ fontWeight: 600, marginTop: 2 }}>{d.title}</div>
                <div className="row small muted" style={{ marginTop: 4 }}>{d.category_name} <StatusBadge status={d.complaint_status} /></div>
              </div>
              <div style={{ textAlign: 'center' }}>
                <div className="score" style={{ fontSize: '1.625rem' }}>{Math.round(d.score * 100)}%</div>
                <div className="small muted">{t('match score')}</div>
                <ArrowRight size={16} aria-hidden style={{ margin: '4px auto 0' }} />
              </div>
              <div style={{ minWidth: 0 }}>
                <div className="eyebrow">{t('Possible original')}</div>
                <Link to={`/app/complaints/${d.candidate_code}`} className="code-pill" style={{ display: 'inline-block', marginTop: 6 }}>{d.candidate_code}</Link>
                <div style={{ fontWeight: 600, marginTop: 2 }}>{d.candidate_title}</div>
                <div style={{ marginTop: 4 }}><StatusBadge status={d.candidate_status} /></div>
              </div>
            </div>
            <hr className="divider" />
            <div className="row wrap">
              <ul className="small muted" style={{ margin: 0, paddingLeft: 16, flex: 1 }}>{d.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
              {d.status === 'pending' && <>
                <Button icon={X} loading={busy === d.id + 'dismiss'} onClick={() => act(d.id, 'dismiss')}>{t('Not a duplicate')}</Button>
                <Button variant="primary" icon={Check} loading={busy === d.id + 'confirm'} onClick={() => act(d.id, 'confirm')}>{t('Confirm duplicate')}</Button>
              </>}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
