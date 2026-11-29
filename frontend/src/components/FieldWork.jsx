import { useState } from 'react';
import { Link } from 'react-router-dom';
import { HardHat, UserPlus, UserMinus, Play, CheckCheck, ClipboardCheck, RotateCcw, Camera, Navigation, ThumbsUp, Hand, History, ImagePlus } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { api } from '../lib/api.js';
import { useApi } from '../lib/hooks.js';
import { dateTime, ago } from '../lib/format.js';
import { Button, Field, Modal, useToast, Empty, Priority } from './ui.jsx';
import { FileDrop, appendFiles } from './Complaints.jsx';

import { t } from '../lib/i18n.jsx';
export const WORK_LABEL = {
  worker_assigned: 'Worker assigned', accepted: 'Assignment accepted', in_progress: 'Work in progress',
  awaiting_verification: 'Awaiting verification', rework_requested: 'Rework requested', verified: 'Verified',
};
const A_LABEL = { assigned: 'Assigned', accepted: 'Accepted', started: 'Working', completed: 'Completed', reassignment_requested: 'Reassignment requested', removed: 'Removed' };
const V_LABEL = { pending: 'Awaiting verification', approved: 'Approved', rejected: 'Rework requested' };

export function WorkBadge({ status }) {
  if (!status) return null;
  return <span className={`badge work-${status}`}><HardHat aria-hidden />{WORK_LABEL[status] || status}</span>;
}

function AssignDialog({ c, onClose, onSaved }) {
  const toast = useToast();
  const { data: workers } = useApi(`/work/workers?department=${c.department_id}`);
  const active = new Set(c.field.assignments.filter((a) => a.status !== 'removed').map((a) => a.worker_id));
  const [sel, setSel] = useState([]);
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    if (!sel.length) return setErr(t('Select at least one worker'));
    setBusy(true);
    try { onSaved(await api.post(`/complaints/${c.code}/workers`, { worker_ids: sel, instructions: instructions.trim() || undefined })); toast.success(t('Workers assigned'), t('They have been notified.')); onClose(); }
    catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={t('Assign field workers')} description={`${c.code} · ${c.department_name}`}
      footer={<><Button onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" icon={UserPlus} loading={busy} onClick={save}>Assign {sel.length || ''}</Button></>}>
      <div className="stack">
        {!workers && <p className="small muted">{t('Loading workers…')}</p>}
        {workers && !workers.length && <Empty icon={HardHat} title={t('No field workers in this department')}>{t('An administrator can add worker accounts in Departments & SLA.')}</Empty>}
        {workers?.length > 0 && (
          <div className="worker-pick" role="group" aria-label={t('Workers')}>
            {workers.map((w) => (
              <label key={w.id} className={`check worker-row${active.has(w.id) ? ' disabled' : ''}`}>
                <input type="checkbox" disabled={active.has(w.id)} checked={sel.includes(w.id)} onChange={(e) => setSel(e.target.checked ? [...sel, w.id] : sel.filter((x) => x !== w.id))} />
                <span style={{ flex: 1 }}><b>{w.name}</b> <span className="mono muted">{w.work_id}</span>{w.is_demo ? <span className="badge badge-demo" style={{ marginLeft: 6 }}>{t('Demo')}</span> : null}</span>
                <span className="small muted">{active.has(w.id) ? 'already assigned' : `${w.open_assignments} open job${w.open_assignments === 1 ? '' : 's'}`}</span>
              </label>
            ))}
          </div>
        )}
        <Field label={t('Instructions for the workers (optional, not shown to the citizen)')} htmlFor="instr">
          <textarea id="instr" className="textarea" style={{ minHeight: 70 }} maxLength={1000} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
        </Field>
        {err && <span className="small" role="alert" style={{ color: 'var(--critical)' }}>{err}</span>}
      </div>
    </Modal>
  );
}

function CompleteDialog({ c, onClose, onSaved }) {
  const toast = useToast();
  const { user } = useAuth();
  const [description, setDescription] = useState('');
  const [remarks, setRemarks] = useState('');
  const [files, setFiles] = useState([]); // after-work photos (required)
  const [before, setBefore] = useState([]); // before-work photos (optional, max 2)
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [failed, setFailed] = useState(false); // upload/server failure (not validation)
  const save = async () => {
    if (description.trim().length < 10) return setErr(t('Describe the work done (at least 10 characters)'));
    if (!files.some((f) => f.type.startsWith('image/'))) return setErr(t('Add at least one after-work photo of the completed repair'));
    const fd = new FormData();
    fd.append('description', description.trim());
    if (remarks.trim()) fd.append('remarks', remarks.trim());
    appendFiles(fd, [...before, ...files]);
    fd.append('phases', JSON.stringify([...before.map(() => 'before'), ...files.map(() => 'after')]));
    setBusy(true); setErr(''); setFailed(false); setProgress(0);
    try { onSaved(await api.upload(`/complaints/${c.code}/work/complete`, fd, setProgress)); toast.success(t('Completion report submitted'), t('Your manager will verify it.')); onClose(); }
    catch (x) {
      const transient = x.status === 0 || x.status >= 500; // network/server problem: offer a retry; validation errors just show the message
      setFailed(transient); setErr(transient ? `${x.message} Your photos are still attached; press Retry to try again.` : x.message);
    } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={t('Submit completion report')} description={`${c.code} · ${user.name} · ${user.work_id}`} wide
      footer={<><Button onClick={onClose}>{t('Cancel')}</Button><Button variant="accent" icon={CheckCheck} loading={busy} onClick={save}>{failed ? 'Retry submit' : 'Submit for verification'}</Button></>}>
      <div className="stack">
        <Field label={t('What was done')} htmlFor="cdesc"><textarea id="cdesc" data-autofocus className="textarea" maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('e.g. Cut the damaged area, cleaned, filled with hot-mix and compacted.')} /></Field>
        <Field label={t('Remarks (optional)')} htmlFor="crem"><input id="crem" className="input" maxLength={1000} value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field>
        <div className="stack-sm">
          <span className="label">{t('Before-work photos (optional, up to 2)')}</span>
          <FileDrop files={before} onChange={setBefore} max={2} cameraLabel={t('Take before-work photo')} />
        </div>
        <div className="stack-sm">
          <span className="label">{t('After-work photos of the completed repair (required)')}</span>
          <FileDrop files={files} onChange={setFiles} max={4 - before.length} cameraLabel={t('Take photo of completed work')} />
          <span className="small muted">{t('Use new photos taken at the site. The citizen’s original photo is rejected as completion evidence.')}</span>
        </div>
        {busy && <div className="progress" aria-label={t('Upload progress')}><i style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
        {err && <div className="notice" role="alert">{err}</div>}
      </div>
    </Modal>
  );
}

function VerifyDialog({ c, completion, onClose, onSaved }) {
  const toast = useToast();
  const [decision, setDecision] = useState('approve');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    if (decision !== 'approve' && note.trim().length < 5) return setErr(t('Tell the worker what to fix or which photos are needed'));
    setBusy(true);
    try { onSaved(await api.post(`/complaints/${c.code}/verify`, { decision, note: note.trim() || undefined })); toast.success(decision === 'approve' ? 'Verified — complaint resolved' : 'Sent back to the worker'); onClose(); }
    catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={t('Verify completion')} description={`${completion.worker_name} · ${completion.work_id} · submitted ${dateTime(completion.submitted_at)}`} wide
      footer={<><Button onClick={onClose}>{t('Cancel')}</Button><Button variant={decision === 'approve' ? 'accent' : 'primary'} icon={decision === 'approve' ? ClipboardCheck : RotateCcw} loading={busy} onClick={save}>{decision === 'approve' ? 'Approve and resolve' : 'Send back'}</Button></>}>
      <div className="stack">
        <Completion comp={completion} />
        <div className="seg" role="radiogroup" aria-label={t('Decision')}>
          {[['approve', 'Approve'], ['rework', 'Request rework'], ['more_photos', 'Request more photos']].map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={decision === k} onClick={() => setDecision(k)}>{l}</button>)}
        </div>
        <Field label={decision === 'approve' ? 'Verification note (optional)' : 'Reason (sent to the worker)'} htmlFor="vnote"><textarea id="vnote" className="textarea" style={{ minHeight: 70 }} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {err && <span className="small" role="alert" style={{ color: 'var(--critical)' }}>{err}</span>}
      </div>
    </Modal>
  );
}

function Completion({ comp }) {
  const [open, setOpen] = useState(null);
  return (
    <div className={`completion v-${comp.verification_status}`}>
      <div className="row wrap">
        <b>{comp.worker_name}</b><span className="mono muted small">{comp.work_id}</span><span className="small muted">{dateTime(comp.submitted_at)}</span>
        <span className="spacer" /><span className={`badge v-badge-${comp.verification_status}`}>{V_LABEL[comp.verification_status]}{comp.rejection_type === 'more_photos' ? ' (more photos)' : ''}</span>
      </div>
      <p className="small" style={{ margin: '6px 0' }}>{comp.description}</p>
      {comp.remarks && <p className="small muted">Remarks: {comp.remarks}</p>}
      <div className="thumbs" style={{ marginTop: 8 }}>
        {comp.photos.map((p) => (
          <button key={p.id} className="thumb" onClick={() => setOpen(p)} aria-label={`View ${p.original_name}`}>
            <img src={`/api/attachments/${p.id}`} alt={`${p.phase === 'before' ? 'Before' : 'After'} work photo`} loading="lazy" /><span className="src-tag">{p.phase === 'before' ? 'Before work' : 'After work'} · {p.source === 'camera' ? 'live' : 'uploaded'}</span>
          </button>
        ))}
      </div>
      {comp.verified_at && <p className="small muted" style={{ marginTop: 6 }}>{comp.verification_status === 'approved' ? 'Verified' : 'Reviewed'} {dateTime(comp.verified_at)}{comp.verified_by_name ? ` by ${comp.verified_by_name}` : ''}{comp.verification_note ? ` — “${comp.verification_note}”` : ''}</p>}
      <Modal open={!!open} onClose={() => setOpen(null)} title={open?.original_name} description={open && `${comp.worker_name} · ${comp.work_id} · ${dateTime(open.created_at)}`} wide>
        {open && <div className="lightbox"><img src={`/api/attachments/${open.id}`} alt="" /></div>}
      </Modal>
    </div>
  );
}

function ReasonDialog({ title, label, optional, confirm, onClose, onSubmit }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { await onSubmit(text.trim()); onClose(); } catch { /* toast shown by caller */ } finally { setBusy(false); } };
  return (
    <Modal open onClose={onClose} title={title} footer={<><Button onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" loading={busy} disabled={!optional && text.trim().length < 3} onClick={go}>{confirm}</Button></>}>
      <Field label={label} htmlFor="reason"><textarea id="reason" data-autofocus className="textarea" style={{ minHeight: 70 }} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} /></Field>
    </Modal>
  );
}

/** Field work panel: one shared view of assignments, progress and evidence for manager, worker, admin and citizen. */
export function FieldWorkPanel({ c, onSaved }) {
  const { user } = useAuth();
  const toast = useToast();
  const f = c.field;
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState(null);
  const isCitizen = user.role === 'citizen';
  const mine = f.my_assignment;
  const pending = f.completions.find((x) => x.verification_status === 'pending');
  const act = async (action, note) => {
    setBusy(action);
    try { onSaved(await api.post(`/complaints/${c.code}/work/${action}`, note ? { note } : {})); toast.success({ accept: 'Assignment accepted', start: 'Work started', request_reassignment: 'Reassignment requested' }[action]); }
    catch (x) { toast.error(t('Could not update'), x.message); if (note) throw x; } finally { setBusy(null); }
  };
  const remove = async (a, reason) => {
    try { onSaved(await api.post(`/complaints/${c.code}/workers/${a.worker_id}/remove`, { reason: reason || undefined })); toast.success(t('Worker removed'), t('Assignment history is kept.')); }
    catch (x) { toast.error(t('Could not remove'), x.message); throw x; }
  };
  const nothing = !f.assignments.length && !f.can_manage;
  if (nothing && isCitizen) return null;
  const active = f.assignments.filter((a) => a.status !== 'removed');
  const removed = f.assignments.filter((a) => a.status === 'removed');

  return (
    <section className="card">
      <div className="card-head"><h3><HardHat size={16} aria-hidden style={{ verticalAlign: -3 }} /> {t('Field work')}</h3><span className="spacer" /><WorkBadge status={f.work_status} /></div>
      <div className="card-body stack">
        {f.can_manage && !['resolved', 'rejected'].includes(c.status) && c.department_id && (
          <div className="row wrap">
            {['assigned', 'in_progress'].includes(c.status) && <Button variant={active.length ? undefined : 'primary'} icon={UserPlus} onClick={() => setDialog({ type: 'assign' })}>{active.length ? 'Add field workers' : 'Assign field workers'}</Button>}
            {pending && <Button variant="accent" icon={ClipboardCheck} onClick={() => setDialog({ type: 'verify', completion: pending })}>{t('Review completion evidence')}</Button>}
          </div>
        )}
        {mine && !['resolved', 'rejected'].includes(c.status) && (
          <div className="worker-actions">
            <div className="small"><b>{t('Your assignment')}</b> · {A_LABEL[mine.status]}{mine.instructions ? <> · Instructions: <i>{mine.instructions}</i></> : null}</div>
            <div className="row wrap">
              {mine.status === 'assigned' && <Button variant="primary" icon={ThumbsUp} loading={busy === 'accept'} onClick={() => act('accept')}>{t('Accept assignment')}</Button>}
              {['assigned', 'accepted'].includes(mine.status) && <Button variant={mine.status === 'accepted' ? 'primary' : undefined} icon={Play} loading={busy === 'start'} onClick={() => act('start')}>{t('Start work')}</Button>}
              {mine.status === 'started' && <Button variant="accent" icon={Camera} onClick={() => setDialog({ type: 'complete' })}>{f.work_status === 'rework_requested' ? 'Submit rework report' : 'Upload photos & submit report'}</Button>}
              {c.lat !== null && <a className="btn" href={`https://www.google.com/maps/dir/?api=1&destination=${c.lat},${c.lng}`} target="_blank" rel="noopener noreferrer"><Navigation aria-hidden />{t('Navigate')}</a>}
              {['assigned', 'accepted', 'started'].includes(mine.status) && <Button variant="ghost" icon={Hand} loading={busy === 'request_reassignment'} onClick={() => setDialog({ type: 'reassign' })}>{t('Request reassignment')}</Button>}
            </div>
            {f.work_status === 'rework_requested' && <div className="notice">{t('The department asked for rework or more photos. Check your notifications for the reason, then submit a new report.')}</div>}
          </div>
        )}

        {active.length > 0 ? (
          <div className="assign-list">
            {active.map((a) => (
              <div key={a.id} className="assign-row">
                <span className="avatar-sm" aria-hidden>{a.worker_name[0]}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div><b>{a.worker_name}</b> <span className="mono muted small">{a.work_id}</span> {a.is_demo ? <span className="badge badge-demo">{t('Demo')}</span> : null}</div>
                  <div className="small muted">Assigned {dateTime(a.assigned_at)}{a.assigned_by_name ? ` by ${a.assigned_by_name}` : ''}{a.started_at ? ` · started ${dateTime(a.started_at)}` : ''}{a.completed_at ? ` · completed ${dateTime(a.completed_at)}` : ''}</div>
                  {!isCitizen && a.status === 'reassignment_requested' && a.note && <div className="small" style={{ color: 'var(--warn)' }}>Reassignment requested: {a.note}</div>}
                </div>
                <span className={`badge a-${a.status}`}>{A_LABEL[a.status]}</span>
                {f.can_manage && c.status !== 'resolved' && <Button size="sm" variant="ghost" icon={UserMinus} aria-label={`Remove ${a.worker_name}`} onClick={() => setDialog({ type: 'remove', a })} />}
              </div>
            ))}
          </div>
        ) : <p className="small muted">{f.can_manage ? 'No field workers assigned yet.' : 'No field worker assigned yet.'}</p>}

        {f.completions.length > 0 && (
          <div className="stack-sm">
            <span className="label">{t('Completion reports')}</span>
            {[...f.completions].reverse().map((comp) => <Completion key={comp.id} comp={comp} />)}
          </div>
        )}
        {!isCitizen && removed.length > 0 && (
          <details>
            <summary className="small"><History size={13} aria-hidden style={{ verticalAlign: -2 }} /> Assignment history ({removed.length} removed)</summary>
            <ul className="small" style={{ margin: '6px 0 0', paddingLeft: 16 }}>{removed.map((a) => <li key={a.id}>{a.worker_name} ({a.work_id}) — assigned {dateTime(a.assigned_at)}, removed {dateTime(a.removed_at)}{a.note ? `: ${a.note}` : ''}</li>)}</ul>
          </details>
        )}
      </div>
      {dialog?.type === 'assign' && <AssignDialog c={c} onClose={() => setDialog(null)} onSaved={onSaved} />}
      {dialog?.type === 'complete' && <CompleteDialog c={c} onClose={() => setDialog(null)} onSaved={onSaved} />}
      {dialog?.type === 'remove' && <ReasonDialog title={`Remove ${dialog.a.worker_name} (${dialog.a.work_id})?`} label={t('Reason (optional, shown to the worker)')} optional confirm="Remove worker"
        onClose={() => setDialog(null)} onSubmit={(r) => remove(dialog.a, r)} />}
      {dialog?.type === 'reassign' && <ReasonDialog title={t('Request reassignment')} label={t('Why should this be reassigned?')} confirm="Send request"
        onClose={() => setDialog(null)} onSubmit={(r) => act('request_reassignment', r)} />}
      {dialog?.type === 'verify' && <VerifyDialog c={c} completion={dialog.completion} onClose={() => setDialog(null)} onSaved={onSaved} />}
    </section>
  );
}

/** Worker home: assignments split into tabs. */
export function WorkerQueue() {
  const { data, error } = useApi('/work/mine', { interval: 15000 });
  const [tab, setTab] = useState('new');
  const tabs = [['new', 'New assignments'], ['in_progress', 'In progress'], ['rework', 'Rework requests'], ['completed', 'Completed']];
  const items = (data || []).filter((x) => x.tab === tab);
  return (
    <section className="card">
      <div className="tabs" role="tablist">
        {tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l} · {(data || []).filter((x) => x.tab === k).length}</button>)}
      </div>
      {error && <Empty icon={HardHat} title={t('Could not load assignments')}>{error.message}</Empty>}
      {data && !items.length && <Empty icon={HardHat} title={t('Nothing here')}>{tab === 'new' ? 'New assignments from your manager will appear here.' : 'No complaints in this list.'}</Empty>}
      {items.map((x) => (
        <Link key={x.assignment_id} to={`/app/complaints/${x.code}`} className="list-row">
          {x.photo_id ? <img className="job-thumb" src={`/api/attachments/${x.photo_id}`} alt="" loading="lazy" /> : <span className="job-thumb" aria-hidden><ImagePlus size={18} /></span>}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="row" style={{ gap: 8 }}><span className="code-pill">{x.code}</span><WorkBadge status={x.work_status} /></div>
            <div style={{ fontWeight: 600, marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{x.title}</div>
            <div className="small muted">{[x.landmark, x.place || x.address, x.district_name].filter(Boolean).join(', ')} · <Priority value={x.priority} /> · assigned {ago(x.assigned_at)}</div>
            {x.description && <div className="small" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{x.description}</div>}
            {x.instructions && <div className="small"><b>{t('Task:')}</b> {x.instructions}</div>}
            {x.assigned_by_name && <div className="small muted">Manager: {x.assigned_by_name}{x.department_name ? ` (${x.department_name})` : ''}{x.assigned_by_phone ? ` · ${x.assigned_by_phone}` : ''}</div>}
          </div>
          <span className={`badge a-${x.assignment_status}`}>{A_LABEL[x.assignment_status]}</span>
        </Link>
      ))}
    </section>
  );
}
