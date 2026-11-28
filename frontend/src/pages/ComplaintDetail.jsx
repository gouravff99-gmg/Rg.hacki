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
import { ComplaintMap } from '../components/MapView.jsx';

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
function BeforeAfter({ before, after, resolvedAt }) {
  const [b, setB] = useState(before[0].id);
  const [a, setA] = useState(after[0].id);
  const [slider, setSlider] = useState(false);
  const [pos, setPos] = useState(50);
  const bi = before.find((x) => x.id === b), ai = after.find((x) => x.id === a);
  return (
    <section className="card">
      <div className="card-head"><h3>Before and after</h3><span className="spacer" />
        <div className="seg" role="radiogroup" aria-label="Comparison view">
          <button type="button" role="radio" aria-checked={!slider} onClick={() => setSlider(false)}>Side by side</button>
          <button type="button" role="radio" aria-checked={slider} onClick={() => setSlider(true)}>Slider</button>
        </div>
      </div>
      <div className="card-body stack-sm">
        {!slider ? (
          <div className="ba-grid">
            <figure><img src={`/api/attachments/${bi.id}`} alt="Before: citizen evidence" /><figcaption><b>Before</b> · {bi.uploader_name} · {dateTime(bi.created_at)} · {srcLabel(bi)}</figcaption></figure>
            <figure><img src={`/api/attachments/${ai.id}`} alt="After: resolution evidence" /><figcaption><b>After</b> · {ai.uploader_name} · {dateTime(ai.created_at)} · {srcLabel(ai)}</figcaption></figure>
          </div>
        ) : (
          <div className="ba-slider" style={{ '--pos': `${pos}%` }}>
            <img src={`/api/attachments/${ai.id}`} alt="After" />
            <img className="ba-top" src={`/api/attachments/${bi.id}`} alt="Before" />
            <span className="ba-tag l">Before</span><span className="ba-tag r">After</span>
            <input type="range" min="0" max="100" value={pos} onChange={(e) => setPos(Number(e.target.value))} aria-label="Reveal before or after" />
          </div>
        )}
        {(before.length > 1 || after.length > 1) && (
          <div className="row wrap small">
            {before.length > 1 && <label className="row">Before <select className="select select-sm" value={b} onChange={(e) => setB(Number(e.target.value))}>{before.map((x, i) => <option key={x.id} value={x.id}>Photo {i + 1}</option>)}</select></label>}
            {after.length > 1 && <label className="row">After <select className="select select-sm" value={a} onChange={(e) => setA(Number(e.target.value))}>{after.map((x, i) => <option key={x.id} value={x.id}>Photo {i + 1}</option>)}</select></label>}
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
  const dispute = async () => {
    setBusy(true);
    try { await api.post(`/complaints/${c.code}/confirm`, { note: 'Reporter says the problem is not fixed' }); onConfirmed(); toast.success('Recorded', 'The department and administration were notified that the problem is not fixed.'); }
    catch (x) { toast.error('Could not record', x.message); } finally { setBusy(false); }
  };
  return (
    <section className="card">
      <div className="card-head"><h3>Accountability</h3></div>
      <div className="card-body stack-sm">
        <dl className="kv small" style={{ margin: 0 }}>
          <dt>Citizens reporting</dt><dd>{acc.reports}{acc.reports > 1 ? ' (incl. linked duplicates)' : ''}</dd>
          <dt>Still broken</dt><dd>{acc.confirmations} unique citizen{acc.confirmations === 1 ? '' : 's'}{acc.last_confirmed_at ? ` · last ${ago(acc.last_confirmed_at)}` : ''}</dd>
          <dt>First reported</dt><dd>{ago(acc.first_reported_at)}</dd>
          <dt>Last official update</dt><dd>{acc.last_department_update_at ? ago(acc.last_department_update_at) : <span className="muted">None yet</span>}</dd>
          <dt>SLA</dt><dd><SlaTag state={acc.sla_state} /></dd>
        </dl>
        {acc.attention_reasons.length > 0 && (
          <div className="notice"><AlertTriangle aria-hidden /><div><b>Needs attention</b><ul style={{ margin: '2px 0 0', paddingLeft: 16 }}>{acc.attention_reasons.map((r) => <li key={r}>{r}</li>)}</ul></div></div>
        )}
        {canDispute && <Button icon={AlertTriangle} loading={busy} onClick={dispute}>Problem is not fixed</Button>}
        {c.confirmed_by_me && user.role === 'citizen' && <span className="small muted">You reported that this problem is not fixed.</span>}
        {c.confirmation_list?.length > 0 && (
          <details>
            <summary className="small">View {c.confirmation_list.length} confirmation{c.confirmation_list.length > 1 ? 's' : ''}</summary>
            <ul className="small" style={{ margin: '6px 0 0', paddingLeft: 16 }}>
              {c.confirmation_list.map((x) => <li key={x.id}>{x.user_name} · {dateTime(x.created_at)}{x.after_resolution ? ' · after resolution' : ''}{x.note ? ` — “${x.note}”` : ''}</li>)}
            </ul>
          </details>
        )}
        {c.linked_reports?.length > 0 && (
          <div className="small"><b>Linked reports</b>{c.linked_reports.map((l) => <div key={l.code}><Link to={`/app/complaints/${l.code}`} className="code-pill">{l.code}</Link> {l.title}</div>)}</div>
        )}
      </div>
    </section>
  );
}

function Evidence({ items }) {
  const [open, setOpen] = useState(null);
  if (!items.length) return <p className="small muted">No files attached.</p>;
  return (
    <>
      <div className="thumbs">
        {items.map((a) => a.mime.startsWith('image/') ? (
          <button key={a.id} className="thumb" onClick={() => setOpen(a)} aria-label={`View ${a.original_name}`}>
            <img src={`/api/attachments/${a.id}`} alt={a.original_name} loading="lazy" />
            <span className="src-tag">{srcLabel(a)}</span>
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
  const suggested = c.suggested_department_id || meta?.categories.find((x) => x.id === c.category_id)?.default_department_id;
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
        <Field label="Department" htmlFor="dept" error={err} hint={suggested ? `${c.suggested_department_id ? 'Confirmed by the citizen' : `Suggested for ${c.category_name}`}: ${meta.departments.find((d) => d.id === suggested)?.name}` : undefined}>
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
    appendFiles(fd, files);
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
  const { user, meta } = useAuth();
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
  const setDistrict = async (id) => {
    setPrioBusy(true);
    try { setData(await api.post(`/complaints/${c.code}/district`, { district_id: id ? Number(id) : null })); toast.success('District updated'); }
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
              {c.original_text && c.original_text !== c.description && (
                <details><summary className="small"><Sparkles size={13} aria-hidden style={{ verticalAlign: -2 }} /> Drafted with the assistant from the citizen’s own words{c.input_language && c.input_language !== 'en' ? ` (${c.input_language})` : ''}</summary>
                  <p className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 6 }}>{c.original_text}</p></details>
              )}
            </div>
          </section>
          {evidence.some((a) => a.mime.startsWith('image/')) && resolution.some((a) => a.mime.startsWith('image/')) && (
            <BeforeAfter before={evidence.filter((a) => a.mime.startsWith('image/'))} after={resolution.filter((a) => a.mime.startsWith('image/'))} resolvedAt={c.resolved_at} />
          )}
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
              <dt>Department</dt><dd>{c.department_name || <span className="muted">Not yet assigned</span>}
                {!c.department_id && c.suggested_department_name && <div className="small muted">Citizen confirmed: {c.suggested_department_name}</div>}</dd>
              {!isCitizen && <><dt>Citizen</dt><dd>{c.citizen_name}</dd></>}
              <dt>District</dt><dd>
                {isAdmin ? (
                  <select className="select select-sm" value={c.district_id || ''} disabled={prioBusy} onChange={(e) => setDistrict(e.target.value)} aria-label="District">
                    <option value="">Not set</option>
                    {meta?.districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                ) : (c.district_name || <span className="muted">Not set</span>)}
              </dd>
              {!isCitizen && c.suggested_priority && c.suggested_priority !== c.priority && <><dt>Suggested</dt><dd className="small">Assistant suggested <b>{c.suggested_priority}</b> priority</dd></>}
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
          <Accountability c={c} onConfirmed={() => reload(true)} />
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
