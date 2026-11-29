import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ShieldCheck, ShieldAlert } from 'lucide-react';
import { useApi } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { ago } from '../lib/format.js';
import { t } from '../lib/i18n.jsx';
import { Button, Empty, Skeleton, useToast } from '../components/ui.jsx';

const LABEL = { ORIGINAL_LIKELY: 'Likely original', AI_GENERATED_SUSPECTED: 'AI-generated suspected', MANIPULATED_SUSPECTED: 'Manipulation suspected', INCONCLUSIVE: 'Inconclusive' };

/** Photos the authenticity check could not clear. An administrator decides; complaints are never rejected automatically. */
export default function ImageReviews() {
  const [status, setStatus] = useState('pending');
  const { data, reload } = useApi(`/admin/image-reviews?status=${status}`);
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const decide = async (id, decision) => {
    setBusy(id + decision);
    try { await api.post(`/admin/image-reviews/${id}`, { decision }); toast.success(t('Decision recorded')); reload(true); }
    catch (x) { toast.error(t('Could not save'), x.message); } finally { setBusy(null); }
  };
  return (
    <>
      <div className="page-head">
        <div><h1>{t('Image authenticity review')}</h1><p>{t('Photos the automatic check could not clear. These are probabilistic signals, not proof; open the complaint to see every signal.')}</p></div>
        <span className="spacer" />
        <div className="seg" role="radiogroup" aria-label={t('Status')}>
          {[['pending', 'Pending'], ['reviewed', 'Reviewed']].map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={status === k} onClick={() => setStatus(k)}>{t(l)}</button>)}
        </div>
      </div>
      {!data && <Skeleton h={200} />}
      {data && !data.length && <div className="card"><Empty icon={ShieldCheck} title={t('Nothing to review')}>{t('Flagged photos appear here after upload.')}</Empty></div>}
      <div className="review-grid stagger">
        {data?.map((x) => (
          <div className="card review-card" key={x.attachment_id}>
            <img src={`/api/attachments/${x.attachment_id}`} alt={x.original_name} loading="lazy" />
            <div className="card-pad stack-sm">
              <div className="row wrap" style={{ gap: 6 }}><span className="badge badge-warn"><ShieldAlert size={12} aria-hidden /> {t(LABEL[x.classification])}</span><span className="small muted">{Math.round(x.confidence * 100)}%</span></div>
              <Link to={`/app/complaints/${x.code}`} className="small"><span className="code-pill">{x.code}</span> {x.title}</Link>
              <span className="small muted">{x.kind === 'resolution' ? t('Completion photo') : t('Citizen photo')} · {ago(x.created_at)}</span>
              {x.review_decision ? <span className="small">{t('Decision')}: <b>{t(x.review_decision === 'genuine' ? 'Genuine' : 'Suspicious')}</b></span> : (
                <div className="row wrap">
                  <Button size="sm" loading={busy === x.attachment_id + 'genuine'} onClick={() => decide(x.attachment_id, 'genuine')}>{t('Genuine')}</Button>
                  <Button size="sm" variant="primary" loading={busy === x.attachment_id + 'suspicious'} onClick={() => decide(x.attachment_id, 'suspicious')}>{t('Suspicious')}</Button>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
