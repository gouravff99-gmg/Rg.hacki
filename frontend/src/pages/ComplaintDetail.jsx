import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft, Building2, HelpCircle, Paperclip, FileText, MapPin, Send, Wrench, CheckCircle2, XCircle, Eye, RotateCcw, Undo2, Copy, Check, X, Link2, AlertTriangle, Sparkles,
} from 'lucide-react';
import { ago } from '../lib/format.js';
import { useAuth } from '../lib/auth.jsx';
import { useApi } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { STATUS, SLA, date, dateTime, dueText, hours } from '../lib/format.js';
import { Button, CopyId, DemoBadge, Empty, Field, Modal, Priority, SlaTag, Skeleton, StatusBadge, useToast } from '../components/ui.jsx';
import { FileDrop, Progress, Timeline, appendFiles } from '../components/Complaints.jsx';
import { FieldWorkPanel } from '../components/FieldWork.jsx';
import { AiAnalysis } from '../components/AiAnalysis.jsx';
import { ComplaintMap } from '../components/MapView.jsx';

import { t } from '../lib/i18n.jsx';
import { CategoryIcon } from '../components/CategoryIcon.jsx';
const ACTION = {
  under_review: { label: 'Mark under review', icon: Eye, variant: 'primary' },
  in_progress: { label: 'Start work', icon: Wrench, variant: 'primary' },
  resolved: { label: 'Mark resolved', icon: CheckCircle2, variant: 'accent' },
  rejected: { label: 'Reject', icon: XCircle, variant: 'danger' },
  assigned: { label: 'Return to assigned', icon: Undo2 },
};
const reopenLabel = (from) => (from === 'resolved' || from === 'rejected' ? { label: 'Reopen', icon: RotateCcw } : null);

const srcLabel = (a) => (a.source === 'camera' ? 'Live capture' : 'Uploaded');

/** Before (citizen evidence) vs after (resolution evidence), side by side with an optional slider. No automated verification is claimed. */
function BeforeAfter({ before, after, resolvedAt, completions = [] }) {
  const [b, setB] = useState(before[0].id);
  // Default to the latest evidence (e.g. the approved resubmission), not the first, possibly rejected, attempt.
  const [a, setA] = useState(after[after.length - 1].id);
  const [slider, setSlider] = useState(false);
  const [pos, setPos] = useState(50);
  const bi = before.find((x) => x.id === b), ai = after.find((x) => x.id === a);
  const comp = completions.find((x) => x.id === ai.completion_id);
  const V = { pending: 'awaiting verification', approved: 'verified by the department', rejected: 'sent back for rework' };
  return (
    <section className="card">
      <div className="card-head"><h3>{t('Before and after')}</h3><span className="spacer" />
        <div className="seg" role="radiogroup" aria-label={t('Comparison view')}>
          <button type="button" role="radio" aria-checked={!slider} onClick={() => setSlider(false)}>{t('Side by side')}</button>
          <button type="button" role="radio" aria-checked={slider} onClick={() => setSlider(true)}>{t('Slider')}</button>
        </div>
      </div>
      <div className="card-body stack-sm">
        {!slider ? (
          <div className="ba-grid">
            <figure><img src={`/api/attachments/${bi.id}`} alt={bi.phase === 'before' ? 'Before: field worker photo before work' : 'Before: citizen evidence'} /><figcaption><b>{t('Before')}</b>{bi.phase === 'before' ? ' (worker, before work)' : ''} · {bi.uploader_name} · {dateTime(bi.created_at)} · {srcLabel(bi)}</figcaption></figure>
            <figure><img src={`/api/attachments/${ai.id}`} alt={t('After: resolution evidence')} /><figcaption><b>{t('After')}</b> · {comp ? `${comp.worker_name} (${comp.work_id})` : ai.uploader_name} · {dateTime(ai.created_at)} · {srcLabel(ai)}{comp ? <> · <b>{V[comp.verification_status]}</b>{comp.remarks ? ` · “${comp.remarks}”` : ''}</> : null}</figcaption></figure>
          </div>
        ) : (
          <div className="ba-slider" style={{ '--pos': `${pos}%` }}>
            <img src={`/api/attachments/${ai.id}`} alt={t('After')} />
            <img className="ba-top" src={`/api/attachments/${bi.id}`} alt={t('Before')} />
            <span className="ba-tag l">{t('Before')}</span><span className="ba-tag r">{t('After')}</span>
            <input type="range" min="0" max="100" value={pos} onChange={(e) => setPos(Number(e.target.value))} aria-label={t('Reveal before or after')} />
          </div>
        )}
        {(before.length > 1 || after.length > 1) && (
          <div className="row wrap small">
            {before.length > 1 && <label className="row">{t('Before')} <select className="select select-sm" value={b} onChange={(e) => setB(Number(e.target.value))}>{before.map((x, i) => <option key={x.id} value={x.id}>Photo {i + 1}</option>)}</select></label>}
            {after.length > 1 && <label className="row">{t('After')} <select className="select select-sm" value={a} onChange={(e) => setA(Number(e.target.value))}>{after.map((x, i) => <option key={x.id} value={x.id}>Photo {i + 1}</option>)}</select></label>}
          </div>
        )}
        <p className="small muted">{resolvedAt ? `Marked resolved ${dateTime(resolvedAt)}. ` : ''}Photos are shown as submitted; the system does not automatically verify that they show the same place or that the work was done.</p>
      </div>
    </section>
  );
}

function Accountability({ c, onConfirmed }) {
  const { user } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const acc = c.accountability;
  const canDispute = user.role === 'citizen' && c.citizen_id === user.id && c.status === 'resolved' && !c.confirmed_by_me;
  const canConfirmFixed = canDispute && !c.citizen_confirmed_at;
  const confirmFixed = async () => {
    setBusy(true);
    try { await api.post(`/complaints/${c.code}/confirm-resolved`, {}); onConfirmed(); toast.success(t('Thank you'), t('You confirmed the problem is fixed.')); }
    catch (x) { toast.error(t('Could not record'), x.message); } finally { setBusy(false); }
  };
  const dispute = async () => {
    setBusy(true);
    try { await api.post(`/complaints/${c.code}/confirm`, { note: 'Reporter says the problem is not fixed' }); onConfirmed(); toast.success(t('Complaint reopened'), t('It went back to the department as in progress, and the field team was asked to revisit.')); }
    catch (x) { toast.error(t('Could not record'), x.message); } finally { setBusy(false); }
  };
  return (
    <section className="card">
      <div className="card-head"><h3>{t('Accountability')}</h3></div>
      <div className="card-body stack-sm">
        <dl className="kv small" style={{ margin: 0 }}>
          <dt>{t('Citizens reporting')}</dt><dd>{acc.reports}{acc.reports > 1 ? ' (incl. linked duplicates)' : ''}</dd>
          <dt>{t('Still broken')}</dt><dd>{acc.confirmations} unique citizen{acc.confirmations === 1 ? '' : 's'}{acc.last_confirmed_at ? ` · last ${ago(acc.last_confirmed_at)}` : ''}</dd>
          <dt>{t('First reported')}</dt><dd>{ago(acc.first_reported_at)}</dd>
          <dt>{t('Last official update')}</dt><dd>{acc.last_department_update_at ? ago(acc.last_department_update_at) : <span className="muted">{t('None yet')}</span>}</dd>
          <dt>{t('SLA')}</dt><dd><SlaTag state={acc.sla_state} /></dd>
        </dl>
        {acc.attention_reasons.length > 0 && (
          <div className="notice"><AlertTriangle aria-hidden /><div><b>{t('Needs attention')}</b><ul style={{ margin: '2px 0 0', paddingLeft: 16 }}>{acc.attention_reasons.map((r) => <li key={r}>{r}</li>)}</ul></div></div>
        )}
        {canDispute && (
          <div className="verify-box">
            <b>{c.citizen_confirmed_at ? t('You confirmed the problem is fixed.') : t('Is the problem fixed?')}</b>
            <span className="small muted">{t('The department verified the repair. Check the completion photos, then tell us.')}</span>
            <div className="row wrap">
              {canConfirmFixed && <Button variant="primary" icon={CheckCircle2} loading={busy} onClick={confirmFixed}>{t('Yes, it is fixed')}</Button>}
              <Button icon={AlertTriangle} loading={busy} onClick={dispute}>{t('Still broken — reopen')}</Button>
            </div>
          </div>
        )}
        {c.escalations?.length > 0 && (
          <div className="stack-sm">
            <b className="small">{t('Escalation history')}</b>
            <ul className="small" style={{ margin: 0, paddingLeft: 16 }}>{c.escalations.map((e) => <li key={`${e.level}-${e.created_at}`}>{t('Level {n}', { n: e.level })}: {t(e.reason)} · {ago(e.created_at)}</li>)}</ul>
            <span className="small muted">{c.escalation_policy?.policy_label || 'Demo escalation policy — not an official government SLA'}</span>
          </div>
        )}
        {c.confirmed_by_me && user.role === 'citizen' && <span className="small muted">{t('You reported that this problem is not fixed.')}</span>}
        {c.confirmation_list?.length > 0 && (
          <details>
            <summary className="small">View {c.confirmation_list.length} confirmation{c.confirmation_list.length > 1 ? 's' : ''}</summary>
            <ul className="small" style={{ margin: '6px 0 0', paddingLeft: 16 }}>
              {c.confirmation_list.map((x) => <li key={x.id}>{x.user_name} · {dateTime(x.created_at)}{x.after_resolution ? ' · after resolution' : ''}{x.note ? ` — “${x.note}”` : ''}</li>)}
            </ul>
          </details>
        )}
        {c.linked_reports?.length > 0 && (
          <div className="small"><b>{t('Linked reports')}</b>{c.linked_reports.map((l) => <div key={l.code}><Link to={`/app/complaints/${l.code}`} className="code-pill">{l.code}</Link> {l.title}</div>)}</div>
        )}
      </div>
    </section>
  );
}

const AUTH_LABEL = { ORIGINAL_LIKELY: 'Likely original', AI_GENERATED_SUSPECTED: 'AI-generated suspected', MANIPULATED_SUSPECTED: 'Manipulation suspected', INCONCLUSIVE: 'Inconclusive' };

/** Image authenticity result for one photo (officials only). Probabilistic signals, never a verdict. */
function Authenticity({ a }) {
  if (!a) return null;
  const r = a.result;
  return (
    <div className="auth-box stack-sm">
      <div className="row wrap" style={{ gap: 6 }}>
        <span className={`badge ${a.classification === 'ORIGINAL_LIKELY' ? 'badge-outline' : 'badge-warn'}`}><ShieldCheck size={12} aria-hidden /> {t(AUTH_LABEL[a.classification])}</span>
        <span className="small muted">{t('confidence')} {Math.round(a.confidence * 100)}%</span>
        {a.review_decision && <span className="badge badge-outline">{t('Admin decision')}: {t(a.review_decision === 'genuine' ? 'Genuine' : 'Suspicious')}</span>}
        {a.review_required && !a.review_decision && <span className="small" style={{ color: 'var(--warn)' }}>{t('Needs administrator review')}</span>}
      </div>
      <ul className="small" style={{ margin: 0, paddingLeft: 16 }}>
        {r.metadata_signals.map((x) => <li key={x.text} style={{ color: x.kind === 'alert' ? 'var(--critical)' : x.kind === 'warn' ? 'var(--warn)' : undefined }}>{x.text}</li>)}
        {r.visual?.status === 'ok' && <li>{t('Visual check')}: {t('AI-generated')} {Math.round(r.visual.ai_generated_likelihood * 100)}%, {t('manipulated')} {Math.round(r.visual.manipulation_likelihood * 100)}%{r.visual.signals.length ? ` · ${r.visual.signals.join(', ')}` : ''}</li>}
        {r.visual?.status !== 'ok' && <li className="muted">{t('Visual check')}: {r.visual?.reason || t('not available')}</li>}
        <li className={r.model_score === null ? 'muted' : undefined}>{t('Detector model')}: {r.model_score !== null ? `${Math.round(r.model_score * 100)}% ${t('AI probability')}` : (r.model?.reason || t('not configured'))}</li>
      </ul>
      <details><summary className="small muted">{t('Limitations')}</summary><ul className="small muted" style={{ margin: 0, paddingLeft: 16 }}>{r.limitations.map((x) => <li key={x}>{x}</li>)}</ul></details>
    </div>
  );
}

function Evidence({ items, assessments = [] }) {
  const [open, setOpen] = useState(null);
  const byId = Object.fromEntries(assessments.map((a) => [a.attachment_id, a]));
  if (!items.length) return <p className="small muted">{t('No files attached.')}</p>;
  return (
    <>
      <div className="thumbs">
        {items.map((a) => a.mime.startsWith('image/') ? (
          <button key={a.id} className="thumb" onClick={() => setOpen(a)} aria-label={`View ${a.original_name}`}>
            <img src={`/api/attachments/${a.id}`} alt={a.original_name} loading="lazy" />
            <span className="src-tag">{srcLabel(a)}</span>
            {byId[a.id] && byId[a.id].classification !== 'ORIGINAL_LIKELY' && !byId[a.id].review_decision && <span className="auth-flag" title={t(AUTH_LABEL[byId[a.id].classification])}><ShieldAlert size={12} aria-hidden /></span>}
            <span className="fname">{a.original_name}</span>
          </button>
        ) : (
          <a key={a.id} className="thumb" href={`/api/attachments/${a.id}`} style={{ textDecoration: 'none' }}>
            <FileText size={24} aria-hidden /><span className="fname">{a.original_name}</span>
          </a>
        ))}
      </div>
      <Modal open={!!open} onClose={() => setOpen(null)} title={open?.original_name} description={open && `${srcLabel(open)} by ${open.uploader_name} · ${dateTime(open.created_at)}`} wide>
        {open && <div className="lightbox"><img src={`/api/attachments/${open.id}`} alt={open.original_name} /></div>}
        {open && <Authenticity a={byId[open.id]} />}
      </Modal>
    </>
  );
}

function Composer({ c, onSaved }) {
  const { user } = useAuth();
  const toast = useToast();
  const [msg, setMsg] = useState('');
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const isCitizen = user.role === 'citizen';
  const send = async (e) => {
    e.preventDefault();
    if (msg.trim().length < 2) return;
    setBusy(true);
    try {
      onSaved(await api.post(`/complaints/${c.code}/notes`, { type: isCitizen ? 'comment' : 'note', message: msg.trim(), shared }));
      setMsg(''); setShared(false);
      toast.success(isCitizen ? 'Reply sent' : shared ? 'Update shared with citizen' : 'Internal note added');
    } catch (x) { toast.error(t('Could not save'), x.message); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={send} className="stack-sm" style={{ marginTop: 20 }}>
      <label className="label" htmlFor="note">{isCitizen ? 'Reply to officials' : user.role === 'staff' ? 'Work note' : 'Administrative note'}</label>
      <textarea id="note" className="textarea" style={{ minHeight: 80 }} maxLength={1000} value={msg} onChange={(e) => setMsg(e.target.value)}
        placeholder={isCitizen ? 'Add details or answer a clarification request…' : 'Visible to officials only unless shared…'} />
      <div className="row">
        {!isCitizen && <label className="check"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />{t('Share with citizen')}</label>}
        <span className="spacer" />
        <Button type="submit" size="sm" variant="primary" icon={Send} loading={busy} disabled={msg.trim().length < 2}>{isCitizen ? 'Send reply' : 'Add note'}</Button>
      </div>
    </form>
  );
}

function Duplicates({ c, onChanged }) {
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const act = async (id, action) => {
    setBusy(id + action);
    try {
      await api.post(`/admin/duplicates/${id}`, { action });
      onChanged();
      toast.success(action === 'confirm' ? 'Linked as duplicate' : 'Suggestion dismissed', action === 'confirm' ? 'The complaint stays open until you change its status.' : undefined);
    } catch (x) { toast.error(t('Action failed'), x.message); } finally { setBusy(null); }
  };
  if (!c.duplicates.length) return <p className="small muted">{t('No similar complaints were found when this was submitted.')}</p>;
  return (
    <div className="stack-sm">
      {c.duplicates.map((d) => (
        <div className="dup" key={d.id}>
          <div className="row">
            <Link to={`/app/complaints/${d.candidate_code}`} className="code-pill" style={{ textDecoration: 'underline' }}>{d.candidate_code}</Link>
            <StatusBadge status={d.candidate_status} />
            <span className="spacer" />
            <span className="score">{Math.round(d.score * 100)}%</span>
          </div>
          <div className="small" style={{ fontWeight: 600 }}>{d.candidate_title}</div>
          <div className="meter" aria-label={`Similarity ${Math.round(d.score * 100)} percent`}><i style={{ width: `${d.score * 100}%` }} /></div>
          <ul className="small muted" style={{ margin: 0, paddingLeft: 16 }}>{d.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
          {d.status === 'pending' ? (
            <div className="row">
              <Button size="sm" icon={Check} variant="primary" loading={busy === d.id + 'confirm'} onClick={() => act(d.id, 'confirm')}>{t('Confirm duplicate')}</Button>
              <Button size="sm" icon={X} loading={busy === d.id + 'dismiss'} onClick={() => act(d.id, 'dismiss')}>{t('Dismiss')}</Button>
            </div>
          ) : <span className="small muted" style={{ textTransform: 'capitalize' }}>{d.status}</span>}
        </div>
      ))}
    </div>
  );
}

function StatusDialog({ c, target, onClose, onSaved }) {
  const { user } = useAuth();
  const toast = useToast();
  const [msg, setMsg] = useState('');
  const [files, setFiles] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const needs = target === 'resolved' || target === 'rejected';
  const save = async () => {
    if (needs && msg.trim().length < 5) return setErr(target === 'resolved' ? 'Describe what was done (at least 5 characters)' : 'Give the citizen a reason');
    setBusy(true);
    try {
      if (files.length) {
        const fd = new FormData();
        appendFiles(fd, files);
        await api.upload(`/complaints/${c.code}/evidence`, fd);
      }
      onSaved(await api.post(`/complaints/${c.code}/status`, { status: target, message: msg.trim() || undefined }));
      toast.success(`Status updated to ${STATUS[target]}`, 'The citizen has been notified.');
      onClose();
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  const a = reopenLabel(c.status) || ACTION[target] || {};
  return (
    <Modal open onClose={onClose} title={`${a.label} · ${c.code}`} description={`${STATUS[c.status]} → ${STATUS[target]}. This is recorded on the timeline and the citizen is notified.`}
      footer={<><Button onClick={onClose}>{t('Cancel')}</Button><Button variant={target === 'rejected' ? 'accent' : 'primary'} loading={busy} onClick={save} icon={a.icon}>{a.label}</Button></>}>
      <div className="stack">
        <Field label={target === 'resolved' ? 'Resolution summary' : target === 'rejected' ? 'Reason for rejection' : 'Message to citizen (optional)'} htmlFor="smsg" error={err}>
          <textarea id="smsg" data-autofocus className="textarea" maxLength={1000} value={msg} onChange={(e) => { setMsg(e.target.value); setErr(''); }}
            placeholder={target === 'resolved' ? 'e.g. Pothole filled with hot-mix asphalt and compacted.' : ''} />
        </Field>
        {target === 'resolved' && user.role !== 'citizen' && (
          <div className="stack-sm"><span className="label">{t('Resolution evidence (recommended)')}</span><FileDrop files={files} onChange={setFiles} /></div>
        )}
      </div>
    </Modal>
  );
}

function AssignDialog({ c, onClose, onSaved }) {
  const { meta } = useAuth();
  const toast = useToast();
  const suggested = c.suggested_department_id || meta?.categories.find((x) => x.id === c.category_id)?.default_department_id;
  const [dept, setDept] = useState(String(c.department_id || suggested || ''));
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!dept) return setErr(t('Choose a department'));
    setBusy(true);
    try {
      onSaved(await api.post(`/complaints/${c.code}/assign`, { department_id: Number(dept), note: note.trim() || undefined }));
      toast.success(t('Department assigned'), t('Department staff and the citizen were notified.'));
      onClose();
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={c.department_id ? 'Reassign department' : 'Assign department'} description={`${c.code} · ${c.category_name}`}
      footer={<><Button onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" icon={Building2} loading={busy} onClick={save}>{t('Assign')}</Button></>}>
      <div className="stack">
        <Field label={t('Department')} htmlFor="dept" error={err} hint={suggested ? `${c.suggested_department_id ? 'Confirmed by the citizen' : `Suggested for ${c.category_name}`}: ${meta.departments.find((d) => d.id === suggested)?.name}` : undefined}>
          <select id="dept" data-autofocus className="select" value={dept} onChange={(e) => { setDept(e.target.value); setErr(''); }}>
            <option value="">{t('Select department')}</option>
            {meta?.departments.map((d) => <option key={d.id} value={d.id}>{d.name} · {d.open_count} open</option>)}
          </select>
        </Field>
        <Field label={t('Internal note (optional)')} htmlFor="anote"><textarea id="anote" className="textarea" style={{ minHeight: 80 }} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('Instructions for the department')} /></Field>
      </div>
    </Modal>
  );
}

function ClarifyDialog({ c, onClose, onSaved }) {
  const toast = useToast();
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { onSaved(await api.post(`/complaints/${c.code}/notes`, { type: 'clarification', message: msg.trim() })); toast.success(t('Clarification requested'), t('The citizen was notified.')); onClose(); }
    catch (x) { toast.error(t('Failed'), x.message); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={t('Request clarification')} description={t('The citizen sees this on their timeline and receives a notification.')}
      footer={<><Button onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" icon={HelpCircle} loading={busy} disabled={msg.trim().length < 5} onClick={save}>{t('Send request')}</Button></>}>
      <Field label={t('Question for the citizen')} htmlFor="cq"><textarea id="cq" data-autofocus className="textarea" maxLength={1000} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder={t('e.g. Could you share a closer photo or the nearest house number?')} /></Field>
    </Modal>
  );
}

function EvidenceDialog({ c, onClose, onSaved }) {
  const toast = useToast();
  const [files, setFiles] = useState([]);
  const [p, setP] = useState(0);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const fd = new FormData();
    appendFiles(fd, files);
    setBusy(true);
    try { onSaved(await api.upload(`/complaints/${c.code}/evidence`, fd, setP)); toast.success(t('Evidence uploaded')); onClose(); }
    catch (x) { toast.error(t('Upload failed'), x.message); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={t('Upload resolution evidence')} description={t('Before/after photos or work completion documents.')}
      footer={<><Button onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" icon={Paperclip} loading={busy} disabled={!files.length} onClick={save}>{t('Upload')}</Button></>}>
      <div className="stack"><FileDrop files={files} onChange={setFiles} />{busy && <div className="progress"><i style={{ width: `${p * 100}%` }} /></div>}</div>
    </Modal>
  );
}

export default function ComplaintDetail() {
  const { code } = useParams();
  const { user, meta } = useAuth();
  const toast = useToast();
  const { data: c, error, loading, setData, reload } = useApi(`/complaints/${code}`, { interval: 10000 }); // polling keeps every role in sync
  const [dialog, setDialog] = useState(null);
  const [tab, setTab] = useState('timeline');
  const [prioBusy, setPrioBusy] = useState(false);

  if (error) return <Empty icon={FileText} title={error.status === 404 ? 'Complaint not found' : 'Could not load complaint'} action={<Link className="btn" to="/app/complaints">{t('Back to complaints')}</Link>}>{error.status === 404 ? 'It may not exist, or you may not have access to it.' : error.message}</Empty>;
  if (loading && !c) return <div className="stack"><Skeleton h={28} w="30%" /><Skeleton h={40} w="70%" /><div className="detail-grid"><Skeleton h={360} /><Skeleton h={360} /></div></div>;

  const isAdmin = user.role === 'admin', isCitizen = user.role === 'citizen', isWorker = user.role === 'staff' && user.staff_role === 'worker', isStaff = user.role === 'staff' && !isWorker;
  const evidence = c.attachments.filter((a) => a.kind === 'evidence');
  const resolution = c.attachments.filter((a) => a.kind === 'resolution');
  const isImg = (a) => a.mime.startsWith('image/');
  const beforeImgs = [...evidence.filter(isImg), ...resolution.filter((a) => isImg(a) && a.phase === 'before')];
  const afterImgs = resolution.filter((a) => isImg(a) && a.phase !== 'before');
  const closed = ['resolved', 'rejected'].includes(c.status);
  const setPriority = async (p) => {
    setPrioBusy(true);
    try { setData(await api.post(`/complaints/${c.code}/priority`, { priority: p })); toast.success(t('Priority updated'), t('SLA deadline recalculated.')); }
    catch (x) { toast.error(t('Failed'), x.message); } finally { setPrioBusy(false); }
  };
  const setDistrict = async (id) => {
    setPrioBusy(true);
    try { setData(await api.post(`/complaints/${c.code}/district`, { district_id: id ? Number(id) : null })); toast.success(t('District updated')); }
    catch (x) { toast.error(t('Failed'), x.message); } finally { setPrioBusy(false); }
  };

  return (
    <>
      <Link to="/app/complaints" className="btn btn-ghost btn-sm" style={{ marginBottom: 12, marginLeft: -10 }}><ArrowLeft aria-hidden />{t('All complaints')}</Link>
      <div className="page-head" style={{ alignItems: 'flex-start' }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="row wrap"><CopyId code={c.code} />{c.is_demo ? <DemoBadge /> : null}<StatusBadge status={c.status} />{!isCitizen && <Priority value={c.priority} />}<SlaTag state={c.sla_state} /></div>
          <h1 style={{ marginTop: 12, overflowWrap: 'anywhere' }}>{c.title}</h1>
          <p>{c.category_name} · submitted {dateTime(c.created_at)}{c.address ? ` · ${c.address}` : ''}</p>
        </div>
      </div>
      {c.duplicate_of && <div className="notice info" style={{ marginBottom: 16 }}><Link2 aria-hidden /><span>{t('Linked as a duplicate of')} <Link to={`/app/complaints/${c.duplicate_of.code}`} style={{ fontWeight: 600 }}>{c.duplicate_of.code}</Link>: {c.duplicate_of.title}</span></div>}

      <div className="detail-grid">
        <div className="stack">
          {isCitizen && c.status !== 'rejected' && <section className="card card-pad"><Progress status={c.status} field={c.field} /></section>}
          <section className="card">
            <div className="card-head"><h3>{t('Description')}</h3></div>
            <div className="card-body stack">
              <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{c.description}</p>
              <div className="stack-sm"><span className="label">{t('Citizen evidence')}</span><Evidence items={evidence} assessments={c.image_assessments} /></div>
              {(resolution.length > 0 || c.status === 'resolved') && <div className="stack-sm"><span className="label">{t('Resolution evidence')}</span><Evidence items={resolution} assessments={c.image_assessments} /></div>}
              {c.original_text && c.original_text !== c.description && (
                <details><summary className="small"><Sparkles size={13} aria-hidden style={{ verticalAlign: -2 }} /> Drafted with the assistant from the citizen’s own words{c.input_language && c.input_language !== 'en' ? ` (${c.input_language})` : ''}</summary>
                  <p className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 6 }}>{c.original_text}</p></details>
              )}
            </div>
          </section>
          {/* Before = citizen evidence + worker before-work photos; After = after-work / resolution photos only. */}
          {beforeImgs.length > 0 && afterImgs.length > 0 && (
            <BeforeAfter before={beforeImgs} after={afterImgs} resolvedAt={c.resolved_at} completions={c.field?.completions || []} />
          )}
          {c.ai_analysis && (
            <section className="card">
              <div className="card-head"><h3>{t('AI analysis & evidence')}</h3><span className="spacer" /><span className="small muted">at submission · {dateTime(c.ai_analysis.created_at)}</span></div>
              <div className="card-body"><AiAnalysis a={c.ai_analysis} official={!isCitizen} /></div>
            </section>
          )}
          <FieldWorkPanel c={c} onSaved={setData} />
          <section className="card">
            <div className="tabs" role="tablist">
              <button role="tab" aria-selected={tab === 'timeline'} onClick={() => setTab('timeline')}>Timeline · {c.events.length}</button>
              <button role="tab" aria-selected={tab === 'location'} onClick={() => setTab('location')}>{t('Location')}</button>
              {isAdmin && <button role="tab" aria-selected={tab === 'duplicates'} onClick={() => setTab('duplicates')}>Duplicate check{c.pending_duplicates ? ` · ${c.pending_duplicates}` : ''}</button>}
            </div>
            <div className="card-body" role="tabpanel">
              {tab === 'timeline' && <><Timeline events={c.events} /><Composer c={c} onSaved={setData} /></>}
              {tab === 'location' && (
                <div className="stack-sm">
                  <div className="row small"><MapPin size={15} aria-hidden />{c.address || 'No address given'}</div>
                  {c.lat !== null ? <ComplaintMap items={[c]} single /> : <p className="small muted">{t('The citizen did not drop a map pin for this complaint.')}</p>}
                </div>
              )}
              {tab === 'duplicates' && <Duplicates c={c} onChanged={() => reload(true)} />}
            </div>
          </section>
        </div>

        <aside className="stack" style={{ position: 'sticky', top: 80 }}>
          <section className="card">
            <div className="card-head"><h3>{t('Details')}</h3></div>
            <dl className="card-body kv" style={{ margin: 0 }}>
              <dt>{t('Status')}</dt><dd><StatusBadge status={c.status} /></dd>
              <dt>{t('Category')}</dt><dd className="cat-line"><CategoryIcon slug={c.category_slug} />{c.category_name}</dd>
              <dt>{t('Department')}</dt><dd>{c.department_name || <span className="muted">{t('Not yet assigned')}</span>}
                {!c.department_id && c.suggested_department_name && <div className="small muted">Citizen confirmed: {c.suggested_department_name}</div>}</dd>
              {c.road_type && <><dt>{t('Road type')}</dt><dd>{c.ai_analysis?.rules?.road_type_label || c.road_type}{c.ai_analysis?.rules?.jurisdiction?.status === 'PENDING_JURISDICTION_REVIEW' && !c.department_id && <div className="small" style={{ color: 'var(--warn)' }}>{t('Pending jurisdiction review')}</div>}</dd></>}
              {(c.locality || c.town || c.taluk || c.state || c.pincode) && <><dt>{t('Area')}</dt><dd>{[c.locality, c.town, c.taluk, c.state, c.pincode].filter(Boolean).join(', ')}</dd></>}
              {c.landmark && <><dt>{t('Landmark')}</dt><dd>{c.landmark}</dd></>}
              {c.severity && <><dt>{t('Severity')}</dt><dd>{c.severity === 'not_assessable' ? 'Not sure' : c.severity} <span className="small muted">{t('(citizen-confirmed)')}</span></dd></>}
              {c.safety_risk && <><dt>{t('Safety risk')}</dt><dd>{c.safety_risk}</dd></>}
              {!isCitizen && c.department_feedback && <><dt>{t('Citizen feedback')}</dt><dd className="small" style={{ color: 'var(--warn)' }}>{c.department_feedback}</dd></>}
              {c.reopened_count > 0 && <><dt>{t('Reopened')}</dt><dd>{c.reopened_count} time{c.reopened_count > 1 ? 's' : ''} by the citizen</dd></>}
              {!isCitizen && <><dt>{t('Citizen')}</dt><dd>{c.citizen_name}</dd></>}
              <dt>{t('District')}</dt><dd>
                {isAdmin ? (
                  <select className="select select-sm" value={c.district_id || ''} disabled={prioBusy} onChange={(e) => setDistrict(e.target.value)} aria-label={t('District')}>
                    <option value="">{t('Not set')}</option>
                    {meta?.districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                ) : (c.district_name || <span className="muted">{t('Not set')}</span>)}
              </dd>
              {!isCitizen && c.suggested_priority && c.suggested_priority !== c.priority && <><dt>{t('Suggested')}</dt><dd className="small">{t('Assistant suggested')} <b>{c.suggested_priority}</b> {t('priority')}</dd></>}
              <dt>{t('Priority')}</dt><dd>
                {isAdmin && !closed ? (
                  <select className="select select-sm" value={c.priority} disabled={prioBusy} onChange={(e) => setPriority(e.target.value)} aria-label={t('Priority')}>
                    {['critical', 'high', 'medium', 'low'].map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}
                  </select>
                ) : <Priority value={c.priority} />}
              </dd>
              <dt>{t('Submitted')}</dt><dd>{dateTime(c.created_at)}</dd>
              {c.assigned_at && <><dt>{t('Assigned')}</dt><dd>{dateTime(c.assigned_at)}</dd></>}
              <dt>{t('Deadline')}</dt><dd>{date(c.due_at)} <span className="muted small">({hours(c.sla_hours)} SLA)</span></dd>
              <dt>{t('SLA')}</dt><dd><SlaTag state={c.sla_state} /><div className="small muted">{dueText(c)}</div></dd>
              {c.resolved_at && <><dt>{t('Resolved')}</dt><dd>{dateTime(c.resolved_at)}</dd></>}
            </dl>
          </section>

          {!isCitizen && !isWorker && (
            <section className="card">
              <div className="card-head"><h3>{isAdmin ? 'Review & actions' : 'Work actions'}</h3></div>
              <div className="card-body stack-sm">
                {isAdmin && !closed && <Button variant={c.department_id ? undefined : 'primary'} icon={Building2} onClick={() => setDialog({ type: 'assign' })}>{c.department_id ? 'Reassign department' : 'Assign department'}</Button>}
                {c.allowed_transitions.map((s) => {
                  const a = reopenLabel(c.status) || ACTION[s];
                  return <Button key={s} variant={a.variant} icon={a.icon} onClick={() => setDialog({ type: 'status', target: s })}>{a.label}</Button>;
                })}
                {isAdmin && !closed && <Button variant="ghost" icon={HelpCircle} onClick={() => setDialog({ type: 'clarify' })}>{t('Request clarification')}</Button>}
                {(isStaff || isAdmin) && c.department_id && <Button variant="ghost" icon={Paperclip} onClick={() => setDialog({ type: 'evidence' })}>{t('Upload resolution evidence')}</Button>}
                {isAdmin && c.pending_duplicates > 0 && <Button variant="ghost" icon={Copy} onClick={() => setTab('duplicates')}>Review {c.pending_duplicates} possible duplicate{c.pending_duplicates > 1 ? 's' : ''}</Button>}
                {!c.allowed_transitions.length && !isAdmin && <p className="small muted">{t('No actions available in the current status.')}</p>}
              </div>
            </section>
          )}
          <Accountability c={c} onConfirmed={() => reload(true)} />
          {isCitizen && c.latest_update && (
            <section className="card card-pad stack-sm"><span className="eyebrow">{t('Latest update')}</span><p>{c.latest_update}</p><span className="small muted">{SLA[c.sla_state]}</span></section>
          )}
        </aside>
      </div>

      {dialog?.type === 'status' && <StatusDialog c={c} target={dialog.target} onClose={() => setDialog(null)} onSaved={setData} />}
      {dialog?.type === 'assign' && <AssignDialog c={c} onClose={() => setDialog(null)} onSaved={setData} />}
      {dialog?.type === 'clarify' && <ClarifyDialog c={c} onClose={() => setDialog(null)} onSaved={setData} />}
      {dialog?.type === 'evidence' && <EvidenceDialog c={c} onClose={() => setDialog(null)} onSaved={setData} />}
    </>
  );
}
