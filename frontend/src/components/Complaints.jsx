import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Search, ArrowUpDown, ArrowUp, ArrowDown, ChevronLeft, ChevronRight, Inbox, Copy, Send, Eye, UserCheck, Wrench,
  CheckCircle2, XCircle, MessageSquare, Flag, Paperclip, StickyNote, HelpCircle, UploadCloud, X, FileText, Camera, Users,
} from 'lucide-react';
import { CameraCapture } from './Capture.jsx';
import { useAuth } from '../lib/auth.jsx';
import { useApi, useDebounced } from '../lib/hooks.js';
import { qs } from '../lib/api.js';
import { STATUS, SLA, date, dateTime, dueText, fileSize } from '../lib/format.js';
import { StatusBadge, Priority, SlaTag, DemoBadge, Skeleton, Empty, Button } from './ui.jsx';

const FILTER_KEYS = ['q', 'status', 'category', 'department', 'district', 'priority', 'sla', 'sort', 'order', 'page'];

/** Searchable, filterable, sortable, paginated complaints table. Filters live in the URL so views are shareable. */
export function ComplaintTable({ pageSize = 15, emptyAction }) {
  const { user, meta } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const f = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) || '']));
  const [q, setQ] = useState(f.q);
  const dq = useDebounced(q);
  const set = (patch) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries({ page: '', ...patch })) v ? next.set(k, v) : next.delete(k);
    setParams(next, { replace: true });
  };
  useEffect(() => { if (dq !== f.q) set({ q: dq }); }, [dq]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data, loading, error } = useApi(`/complaints${qs({ ...f, pageSize })}`, { interval: 30000 });
  const isCitizen = user.role === 'citizen';
  const sortBy = (col) => set({ sort: col, order: f.sort === col && f.order !== 'asc' ? 'asc' : 'desc', page: f.page });
  const SortH = ({ col, cls, children }) => {
    const Icon = f.sort === col ? (f.order === 'asc' ? ArrowUp : ArrowDown) : ArrowUpDown;
    return <th className={cls} aria-sort={f.sort === col ? (f.order === 'asc' ? 'ascending' : 'descending') : undefined}><button onClick={() => sortBy(col)}>{children}<Icon aria-hidden /></button></th>;
  };
  const active = ['q', 'status', 'category', 'department', 'district', 'priority', 'sla'].some((k) => f[k]);
  const pages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;
  const page = Number(f.page) || 1;

  return (
    <div className="card">
      <div className="toolbar" role="search">
        <label className="search">
          <Search aria-hidden />
          <span className="sr-only">Search complaints</span>
          <input className="input input-sm" placeholder="Search ID, title, location…" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <select className="select select-sm" value={f.status} onChange={(e) => set({ status: e.target.value })} aria-label="Filter by status">
          <option value="">All statuses</option>
          <option value="open">All open</option>
          {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select className="select select-sm" value={f.category} onChange={(e) => set({ category: e.target.value })} aria-label="Filter by category">
          <option value="">All categories</option>
          {meta?.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {user.role === 'admin' && (
          <select className="select select-sm" value={f.department} onChange={(e) => set({ department: e.target.value })} aria-label="Filter by department">
            <option value="">All departments</option>
            <option value="none">Unassigned</option>
            {meta?.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        )}
        {user.role === 'admin' && (
          <select className="select select-sm" value={f.district} onChange={(e) => set({ district: e.target.value })} aria-label="Filter by district">
            <option value="">All districts</option>
            <option value="none">No district</option>
            {meta?.districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        )}
        {!isCitizen && <>
          <select className="select select-sm" value={f.priority} onChange={(e) => set({ priority: e.target.value })} aria-label="Filter by priority">
            <option value="">All priorities</option>
            {['critical', 'high', 'medium', 'low'].map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}
          </select>
          <select className="select select-sm" value={f.sla} onChange={(e) => set({ sla: e.target.value })} aria-label="Filter by SLA">
            <option value="">Any SLA state</option>
            {Object.entries(SLA).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </>}
        {active && <Button size="sm" variant="ghost" icon={X} onClick={() => { setQ(''); setParams({}, { replace: true }); }}>Clear</Button>}
      </div>

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <SortH col="code" cls="hide-sm">ID</SortH>
              <SortH col="title">Complaint</SortH>
              {!isCitizen && <th className="hide-sm">Citizen</th>}
              <th className="hide-sm">Department</th>
              {!isCitizen && <SortH col="priority">Priority</SortH>}
              {!isCitizen && <SortH col="pressure" cls="hide-sm">Confirms</SortH>}
              <SortH col="status">Status</SortH>
              <SortH col="created_at" cls="hide-sm">Submitted</SortH>
              <SortH col="due_at">SLA</SortH>
            </tr>
          </thead>
          <tbody>
            {loading && !data && [...Array(6)].map((_, i) => (
              <tr key={i}>{[...Array(isCitizen ? 6 : 9)].map((__, j) => <td key={j}><Skeleton h={14} w={j === 1 ? '80%' : '60%'} /></td>)}</tr>
            ))}
            {data?.items.map((c) => (
              <tr key={c.id} onClick={() => navigate(`/app/complaints/${c.code}`)} onKeyDown={(e) => e.key === 'Enter' && navigate(`/app/complaints/${c.code}`)} tabIndex={0}>
                <td className="hide-sm"><span className="code-pill">{c.code}</span></td>
                <td>
                  <div className="t-title" title={c.title}>{c.title}</div>
                  <div className="t-sub row" style={{ gap: 6 }}>
                    <span className="show-sm code-pill">{c.code}</span>{c.category_name}
                    {c.is_demo ? <DemoBadge /> : null}
                    {c.pending_duplicates > 0 && !isCitizen && <span className="chip" title="Possible duplicate awaiting review"><Copy aria-hidden />Possible duplicate</span>}
                    {c.confirmations > 0 && <span className="chip" title="Unique citizens confirming it is still unresolved"><Users aria-hidden />{c.confirmations} still broken</span>}
                  </div>
                </td>
                {!isCitizen && <td className="nowrap hide-sm">{c.citizen_name}</td>}
                <td className="nowrap hide-sm">{c.department_name || <span className="muted">Unassigned</span>}</td>
                {!isCitizen && <td><Priority value={c.priority} /></td>}
                {!isCitizen && <td className="hide-sm" style={{ fontVariantNumeric: 'tabular-nums' }}>{c.confirmations || <span className="muted">0</span>}</td>}
                <td><StatusBadge status={c.status} /></td>
                <td className="nowrap muted hide-sm">{date(c.created_at)}</td>
                <td><SlaTag state={c.sla_state} short /><div className="t-sub">{dueText(c)}</div></td>
              </tr>
            ))}
          </tbody>
        </table>
        {error && <Empty icon={Inbox} title="Could not load complaints">{error.message}</Empty>}
        {data && !data.items.length && (
          <Empty icon={Inbox} title={active ? 'No complaints match these filters' : 'No complaints yet'} action={!active && emptyAction}>
            {active ? 'Try clearing a filter or searching for a different term.' : isCitizen ? 'When you report a civic issue it will appear here with its live status.' : 'New complaints will appear here as citizens report them.'}
          </Empty>
        )}
      </div>
      {data && data.total > 0 && (
        <div className="pager">
          <span>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, data.total)} of {data.total}</span>
          <span className="spacer" />
          <Button size="sm" icon={ChevronLeft} disabled={page <= 1} onClick={() => set({ page: String(page - 1), sort: f.sort, order: f.order })} aria-label="Previous page" />
          <span>Page {page} / {pages}</span>
          <Button size="sm" icon={ChevronRight} disabled={page >= pages} onClick={() => set({ page: String(page + 1), sort: f.sort, order: f.order })} aria-label="Next page" />
        </div>
      )}
    </div>
  );
}

/* ---------- Timeline ---------- */
const EV_ICON = { status: { submitted: Send, under_review: Eye, assigned: UserCheck, in_progress: Wrench, resolved: CheckCircle2, rejected: XCircle }, assignment: UserCheck, priority: Flag, note: StickyNote, clarification: HelpCircle, comment: MessageSquare, duplicate: Copy, evidence: Paperclip };
function evTitle(e) {
  if (e.type === 'status') return STATUS[e.to_status];
  return { assignment: 'Department assigned', priority: 'Priority updated', note: e.visibility === 'internal' ? 'Internal note' : 'Update from officials', clarification: 'Clarification requested', comment: 'Citizen reply', duplicate: 'Duplicate review', evidence: 'Resolution evidence' }[e.type];
}
export function Timeline({ events }) {
  return (
    <ol className="timeline">
      {[...events].reverse().map((e, i) => {
        const Icon = e.type === 'status' ? EV_ICON.status[e.to_status] : EV_ICON[e.type];
        const tone = e.type === 'status' && e.to_status === 'resolved' ? 'ok' : i === 0 ? 'accent' : e.type === 'status' || e.type === 'assignment' ? 'filled' : '';
        return (
          <li key={e.id} className={e.visibility === 'internal' ? 'internal' : ''} style={{ animationDelay: `${Math.min(i, 8) * 40}ms` }}>
            <span className={`node ${tone}`}>{Icon && <Icon aria-hidden />}</span>
            <div className="t-head">
              <b>{evTitle(e)}</b>
              {e.visibility === 'internal' && <span className="badge badge-outline" style={{ height: 20, fontSize: 11 }}>Internal</span>}
              <span className="t-meta">{dateTime(e.created_at)}{e.actor_name ? ` · ${e.actor_name}` : ''}</span>
            </div>
            {e.message && <div className="t-msg">{e.message}</div>}
          </li>
        );
      })}
    </ol>
  );
}

/** 5-stage progress indicator for citizens. */
export function Progress({ status }) {
  const order = ['submitted', 'under_review', 'assigned', 'in_progress', 'resolved'];
  const idx = status === 'rejected' ? -1 : order.indexOf(status);
  return (
    <div className="steps" aria-label={`Progress: ${STATUS[status]}`}>
      {order.map((s, i) => (
        <div key={s} className={`step${i <= idx ? ' done' : ''}${i === idx ? ' current' : ''}`}>
          <div className="bar">{i <= idx && <i style={{ animationDelay: `${i * 90}ms` }} />}</div>
          <span>{STATUS[s]}</span>
        </div>
      ))}
    </div>
  );
}

/* ---------- File drop with client-side checks (server re-validates by content) ---------- */
const ACCEPT = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

/** Appends files plus their capture source ('camera' | 'upload') to a FormData in matching order. */
export function appendFiles(fd, files) {
  files.forEach((f) => fd.append('files', f));
  if (files.length) fd.append('sources', JSON.stringify(files.map((f) => f.civSource || 'upload')));
}

export function FileDrop({ files, onChange, max = 4, maxBytes = 5 * 1024 * 1024, cameraLabel = 'Capture live photo' }) {
  const input = useRef(null);
  const [over, setOver] = useState(false);
  const [err, setErr] = useState('');
  const [camera, setCamera] = useState(false);
  const [urls, setUrls] = useState([]);
  useEffect(() => {
    const u = files.map((f) => (f.type.startsWith('image/') ? URL.createObjectURL(f) : null));
    setUrls(u);
    return () => u.forEach((x) => x && URL.revokeObjectURL(x));
  }, [files]);
  const add = (list) => {
    setErr('');
    const next = [...files];
    for (const f of list) {
      if (!ACCEPT.includes(f.type)) { setErr(`"${f.name}" is not a JPG, PNG, WEBP or PDF.`); continue; }
      if (f.size > maxBytes) { setErr(`"${f.name}" is larger than ${maxBytes / 1024 / 1024} MB.`); continue; }
      if (next.length >= max) { setErr(`You can attach up to ${max} files.`); break; }
      next.push(f);
    }
    onChange(next);
  };
  return (
    <div className="stack-sm">
      <div className={`drop${over ? ' over' : ''}`} role="button" tabIndex={0}
        onClick={() => input.current.click()} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), input.current.click())}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}>
        <UploadCloud aria-hidden />
        <div style={{ fontWeight: 600, fontSize: 14 }}>Drop photos here or click to browse</div>
        <div className="muted small">JPG, PNG, WEBP or PDF · up to {max} files · {maxBytes / 1024 / 1024} MB each</div>
        <input ref={input} type="file" hidden multiple accept={ACCEPT.join(',')} onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
      </div>
      <div className="row wrap">
        <Button size="sm" icon={Camera} onClick={() => setCamera(true)} disabled={files.length >= max}>{cameraLabel}</Button>
        <span className="small muted">Live capture and uploaded files are labelled separately.</span>
      </div>
      <CameraCapture open={camera} onClose={() => setCamera(false)} onCapture={(f) => add([f])} />
      {err && <span className="error small" role="alert" style={{ color: 'var(--critical)' }}>{err}</span>}
      {files.length > 0 && (
        <div className="thumbs">
          {files.map((f, i) => (
            <div className="thumb" key={`${f.name}-${i}`}>
              {urls[i] ? <img src={urls[i]} alt="" /> : <FileText size={24} aria-hidden />}
              <span className="src-tag">{f.civSource === 'camera' ? 'Live capture' : 'Uploaded'}</span>
              <span className="fname">{f.name} · {fileSize(f.size)}</span>
              <button type="button" className="remove" aria-label={`Remove ${f.name}`} onClick={() => onChange(files.filter((_, j) => j !== i))}><X aria-hidden /></button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
