import { useState } from 'react';
import { Plus, Save, UserPlus } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { useApi } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { hours, ROLE } from '../lib/format.js';
import { Button, Field, Modal, Priority, Skeleton, useToast } from '../components/ui.jsx';

function SlaRow({ p, onSaved }) {
  const [h, setH] = useState(String(p.hours));
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const save = async () => {
    setBusy(true);
    try { const r = await api.put(`/admin/sla/${p.priority}`, { hours: Number(h) }); toast.success('SLA updated', `${r.updated} open complaint deadline(s) recalculated.`); onSaved(); }
    catch (x) { toast.error('Could not save', x.message); } finally { setBusy(false); }
  };
  return (
    <tr style={{ cursor: 'default' }}>
      <td><Priority value={p.priority} /></td>
      <td><input className="input input-sm" style={{ width: 100 }} type="number" min="1" max="2160" value={h} onChange={(e) => setH(e.target.value)} aria-label={`${p.priority} SLA hours`} /></td>
      <td className="muted">{hours(Number(h) || 0)}</td>
      <td style={{ textAlign: 'right' }}><Button size="sm" icon={Save} loading={busy} disabled={Number(h) === p.hours} onClick={save}>Save</Button></td>
    </tr>
  );
}

function CategoryRow({ c, departments, onSaved }) {
  const toast = useToast();
  const update = async (patch) => {
    try { await api.patch(`/admin/categories/${c.id}`, patch); onSaved(); toast.success('Category updated'); }
    catch (x) { toast.error('Could not save', x.message); }
  };
  return (
    <tr style={{ cursor: 'default' }}>
      <td style={{ fontWeight: 600 }}>{c.name}</td>
      <td>
        <select className="select select-sm" value={c.default_department_id || ''} onChange={(e) => update({ default_department_id: e.target.value || null })} aria-label={`Default department for ${c.name}`}>
          <option value="">None</option>
          {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </td>
      <td>
        <select className="select select-sm" value={c.default_priority} onChange={(e) => update({ default_priority: e.target.value })} aria-label={`Default priority for ${c.name}`}>
          {['critical', 'high', 'medium', 'low'].map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </td>
      <td><label className="check"><input type="checkbox" checked={!!c.active} onChange={(e) => update({ active: e.target.checked })} />Active</label></td>
    </tr>
  );
}

function FormModal({ open, onClose, title, fields, submitLabel, onSubmit }) {
  const [v, setV] = useState({});
  const [err, setErr] = useState({});
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true); setErr({});
    try { await onSubmit(v); setV({}); onClose(); } catch (x) { setErr({ [x.details?.field || fields[0].name]: x.message }); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title={title} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={submit}>{submitLabel}</Button></>}>
      <div className="stack">
        {fields.filter((f) => !f.show || f.show(v)).map((f) => (
          <Field key={f.name} label={f.label} htmlFor={`f-${f.name}`} error={err[f.name]} hint={f.hint}>
            {f.options ? (
              <select id={`f-${f.name}`} className="select" value={v[f.name] || ''} onChange={(e) => setV({ ...v, [f.name]: e.target.value })}>
                <option value="">Select…</option>{f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : <input id={`f-${f.name}`} className="input" type={f.type || 'text'} value={v[f.name] || ''} onChange={(e) => setV({ ...v, [f.name]: e.target.value })} />}
          </Field>
        ))}
      </div>
    </Modal>
  );
}

export default function Settings() {
  const { meta, reloadMeta } = useAuth();
  const users = useApi('/admin/users');
  const toast = useToast();
  const [modal, setModal] = useState(null);
  if (!meta) return <Skeleton h={300} />;
  const deptOptions = meta.departments.map((d) => ({ value: d.id, label: d.name }));

  return (
    <>
      <div className="page-head"><div><h1>Departments & SLA</h1><p>Configure routing, resolution deadlines and official accounts.</p></div></div>
      <div className="grid g-1-1" style={{ marginBottom: 16 }}>
        <section className="card">
          <div className="card-head"><h3>Departments</h3><span className="spacer" /><Button size="sm" icon={Plus} onClick={() => setModal('dept')}>Add department</Button></div>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Name</th><th>Code</th><th>Staff</th><th>Open</th></tr></thead>
            <tbody>{meta.departments.map((d) => (
              <tr key={d.id} style={{ cursor: 'default' }}><td><div className="t-title">{d.name}</div><div className="t-sub">{d.description}</div></td><td className="code-pill">{d.code}</td><td>{d.staff_count}</td><td>{d.open_count}</td></tr>
            ))}</tbody>
          </table></div>
        </section>
        <section className="card">
          <div className="card-head"><h3>SLA resolution windows</h3></div>
          <div className="card-body" style={{ paddingBottom: 0 }}><p className="small muted">Deadline = submission time + window for the complaint&apos;s priority. Changes recalculate deadlines for open complaints.</p></div>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Priority</th><th>Hours</th><th>Window</th><th /></tr></thead>
            <tbody>{meta.sla.map((p) => <SlaRow key={p.priority} p={p} onSaved={reloadMeta} />)}</tbody>
          </table></div>
        </section>
      </div>
      <section className="card" style={{ marginBottom: 16 }}>
        <div className="card-head"><h3>Complaint categories</h3><span className="spacer" /><Button size="sm" icon={Plus} onClick={() => setModal('cat')}>Add category</Button></div>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Category</th><th>Suggested department</th><th>Default priority</th><th>Availability</th></tr></thead>
          <tbody>{meta.categories.map((c) => <CategoryRow key={c.id} c={c} departments={meta.departments} onSaved={reloadMeta} />)}</tbody>
        </table></div>
      </section>
      <section className="card" style={{ marginBottom: 16 }}>
        <div className="card-head"><h3>Districts</h3><span className="spacer" /><Button size="sm" icon={Plus} onClick={() => setModal('district')}>Add district</Button></div>
        <div className="card-body small">
          <p className="muted" style={{ marginBottom: 8 }}>Used for district performance ranking. Citizens can pick one when reporting; administrators can set it on any complaint.</p>
          <div className="row wrap" style={{ gap: 6 }}>{meta.districts.map((d) => <span key={d.id} className="badge badge-outline">{d.name}</span>)}</div>
        </div>
      </section>
      <section className="card">
        <div className="card-head"><h3>Official accounts</h3><span className="spacer" /><Button size="sm" icon={UserPlus} onClick={() => setModal('user')}>Add official</Button></div>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Department</th></tr></thead>
          <tbody>{users.data?.map((u) => (
            <tr key={u.id} style={{ cursor: 'default' }}><td style={{ fontWeight: 600 }}>{u.name}</td><td className="muted">{u.email}</td><td>{ROLE[u.role]}</td><td>{u.department_name || '—'}</td></tr>
          ))}</tbody>
        </table></div>
      </section>

      <FormModal open={modal === 'dept'} onClose={() => setModal(null)} title="Add department" submitLabel="Create department"
        fields={[{ name: 'name', label: 'Name' }, { name: 'code', label: 'Short code', hint: 'Letters and numbers, e.g. PRK' }, { name: 'description', label: 'Description (optional)' }]}
        onSubmit={async (v) => { await api.post('/admin/departments', v); await reloadMeta(); toast.success('Department created'); }} />
      <FormModal open={modal === 'district'} onClose={() => setModal(null)} title="Add district" submitLabel="Add district"
        fields={[{ name: 'name', label: 'District name' }]}
        onSubmit={async (v) => { await api.post('/admin/districts', v); await reloadMeta(); toast.success('District added'); }} />
      <FormModal open={modal === 'cat'} onClose={() => setModal(null)} title="Add category" submitLabel="Create category"
        fields={[{ name: 'name', label: 'Name' }, { name: 'default_department_id', label: 'Suggested department', options: deptOptions }, { name: 'default_priority', label: 'Default priority', options: ['critical', 'high', 'medium', 'low'].map((p) => ({ value: p, label: p })) }]}
        onSubmit={async (v) => { await api.post('/admin/categories', v); await reloadMeta(); toast.success('Category created'); }} />
      <FormModal open={modal === 'user'} onClose={() => setModal(null)} title="Add official account" submitLabel="Create account"
        fields={[{ name: 'name', label: 'Full name' }, { name: 'email', label: 'Email', type: 'email' }, { name: 'role', label: 'Role', options: [{ value: 'staff', label: 'Department official' }, { value: 'admin', label: 'Administrator' }] },
          { name: 'department_id', label: 'Department', options: deptOptions, show: (v) => v.role === 'staff' }, { name: 'password', label: 'Temporary password', type: 'password', hint: 'At least 8 characters with letters and numbers' }]}
        onSubmit={async (v) => { await api.post('/admin/users', v); users.reload(true); reloadMeta(); toast.success('Account created'); }} />
    </>
  );
}
