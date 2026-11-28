import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft, Building2, HelpCircle, Paperclip, FileText, MapPin, Send, Wrench, CheckCircle2, XCircle, Eye, RotateCcw, Undo2, Copy, Check, X, Link2,
} from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { useApi } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { STATUS, SLA, date, dateTime, dueText, hours } from '../lib/format.js';
import { Button, CopyId, DemoBadge, Empty, Field, Modal, Priority, SlaTag, Skeleton, StatusBadge, useToast } from '../components/ui.jsx';
import { FileDrop, Progress, Timeline } from '../components/Complaints.jsx';
import { ComplaintMap } from '../components/MapView.jsx';

const ACTION = {
  under_review: { label: 'Mark under review', icon: Eye, variant: 'primary' },
  in_progress: { label: 'Start work', icon: Wrench, variant: 'primary' },
  resolved: { label: 'Mark resolved', icon: CheckCircle2, variant: 'accent' },
  rejected: { label: 'Reject', icon: XCircle, variant: 'danger' },
  assigned: { label: 'Return to assigned', icon: Undo2 },
};
const reopenLabel = (from) => (from === 'resolved' || from === 'rejected' ? { label: 'Reopen', icon: RotateCcw } : null);

function Evidence({ items }) {
  const [open, setOpen] = useState(null);
  if (!items.length) return <p className="small muted">No files attached.</p>;
  return (
    <>
      <div className="thumbs">
        {items.map((a) => a.mime.startsWith('image/') ? (
          <button key={a.id} className="thumb" onClick={() => setOpen(a)} aria-label={`View ${a.original_name}`}>
            <img src={`/api/attachments/${a.id}`} alt={a.original_name} loading="lazy" />
            <span className="fname">{a.original_name}</span>
          </button>
        ) : (
          <a key={a.id} className="thumb" href={`/api/attachments/${a.id}`} style={{ textDecoration: 'none' }}>
            <FileText size={24} aria-hidden /><span className="fname">{a.original_name}</span>
          </a>
        ))}
      </div>
      <Modal open={!!open} onClose={() => setOpen(null)} title={open?.original_name} description={open && `Uploaded ${dateTime(open.created_at)}`} wide>
        {open && <div className="lightbox"><img src={`/api/attachments/${open.id}`} alt={open.original_name} /></div>}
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
    } catch (x) { toast.error('Could not save', x.message); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={send} className="stack-sm" style={{ marginTop: 20 }}>
      <label className="label" htmlFor="note">{isCitizen ? 'Reply to officials' : user.role === 'staff' ? 'Work note' : 'Administrative note'}</label>
      <textarea id="note" className="textarea" style={{ minHeight: 80 }} maxLength={1000} value={msg} onChange={(e) => setMsg(e.target.value)}
        placeholder={isCitizen ? 'Add details or answer a clarification request…' : 'Visible to officials only unless shared…'} />
      <div className="row">
        {!isCitizen && <label className="check"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />Share with citizen</label>}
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
    } catch (x) { toast.error('Action failed', x.message); } finally { setBusy(null); }
  };
  if (!c.duplicates.length) return <p className="small muted">No similar complaints were found when this was submitted.</p>;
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
              <Button size="sm" icon={Check} variant="primary" loading={busy === d.id + 'confirm'} onClick={() => act(d.id, 'confirm')}>Confirm duplicate</Button>
              <Button size="sm" icon={X} loading={busy === d.id + 'dismiss'} onClick={() => act(d.id, 'dismiss')}>Dismiss</Button>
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
        files.forEach((f) => fd.append('files', f));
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
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant={target === 'rejected' ? 'accent' : 'primary'} loading={busy} onClick={save} icon={a.icon}>{a.label}</Button></>}>
      <div className="stack">
        <Field label={target === 'resolved' ? 'Resolution summary' : target === 'rejected' ? 'Reason for rejection' : 'Message to citizen (optional)'} htmlFor="smsg" error={err}>
          <textarea id="smsg" data-autofocus className="textarea" maxLength={1000} value={msg} onChange={(e) => { setMsg(e.target.value); setErr(''); }}
            placeholder={target === 'resolved' ? 'e.g. Pothole filled with hot-mix asphalt and compacted.' : ''} />
        </Field>
        {target === 'resolved' && user.role !== 'citizen' && (
          <div className="stack-sm"><span className="label">Resolution evidence (recommended)</span><FileDrop files={files} onChange={setFiles} /></div>
        )}
      </div>
    </Modal>
  );
}

function AssignDialog({ c, onClose, onSaved }) {
  const { meta } = useAuth();
  const toast = useToast();
  const suggested = meta?.categories.find((x) => x.id === c.category_id)?.default_department_id;
  const [dept, setDept] = useState(String(c.department_id || suggested || ''));
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!dept) return setErr('Choose a department');
    setBusy(true);
    try {
      onSaved(await api.post(`/complaints/${c.code}/assign`, { department_id: Number(dept), note: note.trim() || undefined }));
      toast.success('Department assigned', 'Department staff and the citizen were notified.');
      onClose();
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={c.department_id ? 'Reassign department' : 'Assign department'} description={`${c.code} · ${c.category_name}`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" icon={Building2} loading={busy} onClick={save}>Assign</Button></>}>
      <div className="stack">
        <Field label="Department" htmlFor="dept" error={err} hint={suggested ? `Suggested for ${c.category_name}: ${meta.departments.find((d) => d.id === suggested)?.name}` : undefined}>
          <select id="dept" data-autofocus className="select" value={dept} onChange={(e) => { setDept(e.target.value); setErr(''); }}>
            <option value="">Select department</option>
            {meta?.departments.map((d) => <option key={d.id} value={d.id}>{d.name} · {d.open_count} open</option>)}
          </select>
        </Field>
        <Field label="Internal note (optional)" htmlFor="anote"><textarea id="anote" className="textarea" style={{ minHeight: 80 }} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Instructions for the department" /></Field>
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
    try { onSaved(await api.post(`/complaints/${c.code}/notes`, { type: 'clarification', message: msg.trim() })); toast.success('Clarification requested', 'The citizen was notified.'); onClose(); }
    catch (x) { toast.error('Failed', x.message); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Request clarification" description="The citizen sees this on their timeline and receives a notification."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" icon={HelpCircle} loading={busy} disabled={msg.trim().length < 5} onClick={save}>Send request</Button></>}>
      <Field label="Question for the citizen" htmlFor="cq"><textarea id="cq" data-autofocus className="textarea" maxLength={1000} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="e.g. Could you share a closer photo or the nearest house number?" /></Field>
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
    files.forEach((f) => fd.append('files', f));
    setBusy(true);
    try { onSaved(await api.upload(`/complaints/${c.code}/evidence`, fd, setP)); toast.success('Evidence uploaded'); onClose(); }
    catch (x) { toast.error('Upload failed', x.message); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Upload resolution evidence" description="Before/after photos or work completion documents."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" icon={Paperclip} loading={busy} disabled={!files.length} onClick={save}>Upload</Button></>}>
      <div className="stack"><FileDrop files={files} onChange={setFiles} />{busy && <div className="progress"><i style={{ width: `${p * 100}%` }} /></div>}</div>
    </Modal>
  );
}

export default function ComplaintDetail() {
  const { code } = useParams();
  const { user } = useAuth();
  const toast = useToast();
  const { data: c, error, loading, setData, reload } = useApi(`/complaints/${code}`, { interval: 30000 });
  const [dialog, setDialog] = useState(null);
  const [tab, setTab] = useState('timeline');
  const [prioBusy, setPrioBusy] = useState(false);

  if (error) return <Empty icon={FileText} title={error.status === 404 ? 'Complaint not found' : 'Could not load complaint'} action={<Link className="btn" to="/app/complaints">Back to complaints</Link>}>{error.status === 404 ? 'It may not exist, or you may not have access to it.' : error.message}</Empty>;
  if (loading && !c) return <div className="stack"><Skeleton h={28} w="30%" /><Skeleton h={40} w="70%" /><div className="detail-grid"><Skeleton h={360} /><Skeleton h={360} /></div></div>;

  const isAdmin = user.role === 'admin', isStaff = user.role === 'staff', isCitizen = user.role === 'citizen';
  const evidence = c.attachments.filter((a) => a.kind === 'evidence');
  const resolution = c.attachments.filter((a) => a.kind === 'resolution');
  const closed = ['resolved', 'rejected'].includes(c.status);
  const setPriority = async (p) => {
    setPrioBusy(true);
    try { setData(await api.post(`/complaints/${c.code}/priority`, { priority: p })); toast.success('Priority updated', 'SLA deadline recalculated.'); }
    catch (x) { toast.error('Failed', x.message); } finally { setPrioBusy(false); }
  };

  return (
    <>
      <Link to="/app/complaints" className="btn btn-ghost btn-sm" style={{ marginBottom: 12, marginLeft: -10 }}><ArrowLeft aria-hidden />All complaints</Link>
      <div className="page-head" style={{ alignItems: 'flex-start' }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="row wrap"><CopyId code={c.code} />{c.is_demo ? <DemoBadge /> : null}<StatusBadge status={c.status} />{!isCitizen && <Priority value={c.priority} />}<SlaTag state={c.sla_state} /></div>
          <h1 style={{ marginTop: 12, overflowWrap: 'anywhere' }}>{c.title}</h1>
          <p>{c.category_name} · submitted {dateTime(c.created_at)}{c.address ? ` · ${c.address}` : ''}</p>
        </div>
      </div>
      {c.duplicate_of && <div className="notice info" style={{ marginBottom: 16 }}><Link2 aria-hidden /><span>Linked as a duplicate of <Link to={`/app/complaints/${c.duplicate_of.code}`} style={{ fontWeight: 600 }}>{c.duplicate_of.code}</Link>: {c.duplicate_of.title}</span></div>}

      <div className="detail-grid">
        <div className="stack">
          {isCitizen && c.status !== 'rejected' && <section className="card card-pad"><Progress status={c.status} /></section>}
          <section className="card">
            <div className="card-head"><h3>Description</h3></div>
            <div className="card-body stack">
              <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{c.description}</p>
              <div className="stack-sm"><span className="label">Citizen evidence</span><Evidence items={evidence} /></div>
              {(resolution.length > 0 || c.status === 'resolved') && <div className="stack-sm"><span className="label">Resolution evidence</span><Evidence items={resolution} /></div>}
            </div>
          </section>
          <section className="card">
            <div className="tabs" role="tablist">
              <button role="tab" aria-selected={tab === 'timeline'} onClick={() => setTab('timeline')}>Timeline · {c.events.length}</button>
              <button role="tab" aria-selected={tab === 'location'} onClick={() => setTab('location')}>Location</button>
              {isAdmin && <button role="tab" aria-selected={tab === 'duplicates'} onClick={() => setTab('duplicates')}>Duplicate check{c.pending_duplicates ? ` · ${c.pending_duplicates}` : ''}</button>}
            </div>
            <div className="card-body" role="tabpanel">
              {tab === 'timeline' && <><Timeline events={c.events} /><Composer c={c} onSaved={setData} /></>}
              {tab === 'location' && (
                <div className="stack-sm">
                  <div className="row small"><MapPin size={15} aria-hidden />{c.address || 'No address given'}</div>
                  {c.lat !== null ? <ComplaintMap items={[c]} single /> : <p className="small muted">The citizen did not drop a map pin for this complaint.</p>}
                </div>
              )}
              {tab === 'duplicates' && <Duplicates c={c} onChanged={() => reload(true)} />}
            </div>
          </section>
        </div>

        <aside className="stack" style={{ position: 'sticky', top: 80 }}>
          <section className="card">
            <div className="card-head"><h3>Details</h3></div>
            <dl className="card-body kv" style={{ margin: 0 }}>
              <dt>Status</dt><dd><StatusBadge status={c.status} /></dd>
              <dt>Category</dt><dd>{c.category_name}</dd>
              <dt>Department</dt><dd>{c.department_name || <span className="muted">Not yet assigned</span>}</dd>
              {!isCitizen && <><dt>Citizen</dt><dd>{c.citizen_name}</dd></>}
              <dt>Priority</dt><dd>
                {isAdmin && !closed ? (
                  <select className="select select-sm" value={c.priority} disabled={prioBusy} onChange={(e) => setPriority(e.target.value)} aria-label="Priority">
                    {['critical', 'high', 'medium', 'low'].map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}
                  </select>
                ) : <Priority value={c.priority} />}
              </dd>
              <dt>Submitted</dt><dd>{dateTime(c.created_at)}</dd>
              {c.assigned_at && <><dt>Assigned</dt><dd>{dateTime(c.assigned_at)}</dd></>}
              <dt>Deadline</dt><dd>{date(c.due_at)} <span className="muted small">({hours(c.sla_hours)} SLA)</span></dd>
              <dt>SLA</dt><dd><SlaTag state={c.sla_state} /><div className="small muted">{dueText(c)}</div></dd>
              {c.resolved_at && <><dt>Resolved</dt><dd>{dateTime(c.resolved_at)}</dd></>}
            </dl>
          </section>

          {!isCitizen && (
            <section className="card">
              <div className="card-head"><h3>{isAdmin ? 'Review & actions' : 'Work actions'}</h3></div>
              <div className="card-body stack-sm">
                {isAdmin && !closed && <Button variant={c.department_id ? undefined : 'primary'} icon={Building2} onClick={() => setDialog({ type: 'assign' })}>{c.department_id ? 'Reassign department' : 'Assign department'}</Button>}
                {c.allowed_transitions.map((s) => {
                  const a = reopenLabel(c.status) || ACTION[s];
                  return <Button key={s} variant={a.variant} icon={a.icon} onClick={() => setDialog({ type: 'status', target: s })}>{a.label}</Button>;
                })}
                {isAdmin && !closed && <Button variant="ghost" icon={HelpCircle} onClick={() => setDialog({ type: 'clarify' })}>Request clarification</Button>}
                {(isStaff || isAdmin) && c.department_id && <Button variant="ghost" icon={Paperclip} onClick={() => setDialog({ type: 'evidence' })}>Upload resolution evidence</Button>}
                {isAdmin && c.pending_duplicates > 0 && <Button variant="ghost" icon={Copy} onClick={() => setTab('duplicates')}>Review {c.pending_duplicates} possible duplicate{c.pending_duplicates > 1 ? 's' : ''}</Button>}
                {!c.allowed_transitions.length && !isAdmin && <p className="small muted">No actions available in the current status.</p>}
              </div>
            </section>
          )}
          {isCitizen && c.latest_update && (
            <section className="card card-pad stack-sm"><span className="eyebrow">Latest update</span><p>{c.latest_update}</p><span className="small muted">{SLA[c.sla_state]}</span></section>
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
