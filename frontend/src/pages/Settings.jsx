import { useState } from 'react';
import { Plus, Save, UserPlus } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { useApi } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { hours, ROLE } from '../lib/format.js';
import { Button, Field, Modal, Priority, Skeleton, useToast } from '../components/ui.jsx';

import { t } from '../lib/i18n.jsx';

const POLICY_LABEL = 'Demo escalation policy — not an official government SLA';

function SlaRow({ p, onSaved }) {
  const [h, setH] = useState(String(p.hours));
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const save = async () => {
    setBusy(true);
    try { const r = await api.put(`/admin/sla/${p.priority}`, { hours: Number(h) }); toast.success(t('SLA updated'), `${r.updated} open complaint deadline(s) recalculated.`); onSaved(); }
    catch (x) { toast.error(t('Could not save'), x.message); } finally { setBusy(false); }
  };
  return (
    <tr style={{ cursor: 'default' }}>
      <td><Priority value={p.priority} /></td>
      <td><input className="input input-sm" style={{ width: 100 }} type="number" min="1" max="2160" value={h} onChange={(e) => setH(e.target.value)} aria-label={`${p.priority} SLA hours`} /></td>
      <td className="muted">{hours(Number(h) || 0)}</td>
      <td style={{ textAlign: 'right' }}><Button size="sm" icon={Save} loading={busy} disabled={Number(h) === p.hours} onClick={save}>{t('Save')}</Button></td>
    </tr>
  );
}

function EscalationSettings({ config, onSaved }) {
  const [levels, setLevels] = useState(config.levels.map((l) => ({ ...l })));
  const [sweep, setSweep] = useState(String(config.sweep_minutes));
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const save = async () => {
    setBusy(true);
    try {
      await api.put('/admin/escalation', { sweep_minutes: Number(sweep), levels: levels.map((l) => ({ ...l, when_window_used: Number(l.when_window_used) })) });
      toast.success(t('Escalation settings updated'));
      onSaved();
    } catch (x) { toast.error(t('Could not save'), x.message); } finally { setBusy(false); }
  };
  const update = (i, patch) => setLevels(levels.map((l, n) => n === i ? { ...l, ...patch } : l));
  return (
    <section className="card" style={{ marginBottom: 16 }}>
      <div className="card-head"><h3>{t('Escalation thresholds')}</h3><span className="spacer" /><Button size="sm" icon={Save} loading={busy} onClick={save}>{t('Save escalation settings')}</Button></div>
      <div className="card-body">
        <div className="synthetic-banner" role="note"><b>{POLICY_LABEL}</b></div>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>{t('Level')}</th><th>{t('Window used')}</th><th>Rule</th><th>{t('Notify')}</th></tr></thead>
          <tbody>{levels.map((l, i) => (
            <tr key={l.level} style={{ cursor: 'default' }}>
              <td>{l.level}</td>
              <td><input className="input input-sm" style={{ width: 100 }} type="number" step="0.05" min="0.1" max="10" value={l.when_window_used} onChange={(e) => update(i, { when_window_used: e.target.value })} aria-label={`Level ${l.level} window used`} /></td>
              <td><input className="input input-sm" value={l.label} maxLength={120} onChange={(e) => update(i, { label: e.target.value })} aria-label={`Level ${l.level} rule`} /></td>
              <td><select className="select select-sm" value={l.notify.join(',')} onChange={(e) => update(i, { notify: e.target.value.split(',') })} aria-label={`Level ${l.level} notify`}>
                <option value="department">{t('Department manager')}</option>
                <option value="admin">{t('Administrator')}</option>
                <option value="department,admin">{t('Department manager')} + {t('Administrator')}</option>
              </select></td>
            </tr>
          ))}</tbody>
        </table></div>
        <div className="row wrap" style={{ gap: 8, alignItems: 'center', marginTop: 10 }}>
          <label className="label" htmlFor="esc-sweep">{t('Sweep interval (minutes)')}</label>
          <input id="esc-sweep" className="input input-sm" style={{ width: 110 }} type="number" min="1" max="1440" value={sweep} onChange={(e) => setSweep(e.target.value)} />
          <span className="small muted">{t('Changes apply to every open complaint; each level is recorded once per deadline.')}</span>
        </div>
      </div>
    </section>
  );
}

function CategoryRow({ c, departments, onSaved }) {
  const toast = useToast();
  const update = async (patch) => {
    try { await api.patch(`/admin/categories/${c.id}`, patch); onSaved(); toast.success(t('Category updated')); }
    catch (x) { toast.error(t('Could not save'), x.message); }
  };
  return (
    <tr style={{ cursor: 'default' }}>
      <td style={{ fontWeight: 600 }}>{c.name}</td>
      <td>
        <select className="select select-sm" value={c.default_department_id || ''} onChange={(e) => update({ default_department_id: e.target.value || null })} aria-label={`Default department for ${c.name}`}>
          <option value="">{t('None')}</option>
          {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </td>
      <td>
        <select className="select select-sm" value={c.default_priority} onChange={(e) => update({ default_priority: e.target.value })} aria-label={`Default priority for ${c.name}`}>
          {['critical', 'high', 'medium', 'low'].map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </td>
      <td><label className="check"><input type="checkbox" checked={!!c.active} onChange={(e) => update({ active: e.target.checked })} />{t('Active')}</label></td>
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
    <Modal open={open} onClose={onClose} title={title} footer={<><Button onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" loading={busy} onClick={submit}>{submitLabel}</Button></>}>
      <div className="stack">
        {fields.filter((f) => !f.show || f.show(v)).map((f) => (
          <Field key={f.name} label={f.label} htmlFor={`f-${f.name}`} error={err[f.name]} hint={f.hint}>
            {f.options ? (
              <select id={`f-${f.name}`} className="select" value={v[f.name] || ''} onChange={(e) => setV({ ...v, [f.name]: e.target.value })}>
                <option value="">{t('Select…')}</option>{f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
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
      <div className="page-head"><div><h1>{t('Departments & SLA')}</h1><p>{t('Configure routing, resolution deadlines and official accounts.')}</p></div></div>
      <div className="grid g-1-1" style={{ marginBottom: 16 }}>
        <section className="card">
          <div className="card-head"><h3>{t('Departments')}</h3><span className="spacer" /><Button size="sm" icon={Plus} onClick={() => setModal('dept')}>{t('Add department')}</Button></div>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>{t('Name')}</th><th>{t('Code')}</th><th>{t('Staff')}</th><th>{t('Open')}</th></tr></thead>
            <tbody>{meta.departments.map((d) => (
              <tr key={d.id} style={{ cursor: 'default' }}><td><div className="t-title">{d.name}</div><div className="t-sub">{d.description}</div></td><td className="code-pill">{d.code}</td><td>{d.staff_count}</td><td>{d.open_count}</td></tr>
            ))}</tbody>
          </table></div>
        </section>
        <section className="card">
          <div className="card-head"><h3>{t('SLA resolution windows')}</h3></div>
          <div className="card-body" style={{ paddingBottom: 0 }}><p className="small muted">{t('Deadline = submission time + window for the complaint\'s priority. Changes recalculate deadlines for open complaints.')}</p><div className="synthetic-banner" role="note"><b>{POLICY_LABEL}</b></div></div>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>{t('Priority')}</th><th>{t('Hours')}</th><th>{t('Window')}</th><th /></tr></thead>
            <tbody>{meta.sla.map((p) => <SlaRow key={p.priority} p={p} onSaved={reloadMeta} />)}</tbody>
          </table></div>
        </section>
      </div>
      <EscalationSettings key={JSON.stringify(meta.escalation)} config={meta.escalation || { levels: [], sweep_minutes: 10, policy_label: POLICY_LABEL }} onSaved={reloadMeta} />
      <section className="card" style={{ marginBottom: 16 }}>
        <div className="card-head"><h3>{t('Complaint categories')}</h3><span className="spacer" /><Button size="sm" icon={Plus} onClick={() => setModal('cat')}>{t('Add category')}</Button></div>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>{t('Category')}</th><th>{t('Suggested department')}</th><th>{t('Default priority')}</th><th>{t('Availability')}</th></tr></thead>
          <tbody>{meta.categories.map((c) => <CategoryRow key={c.id} c={c} departments={meta.departments} onSaved={reloadMeta} />)}</tbody>
        </table></div>
      </section>
      <section className="card" style={{ marginBottom: 16 }}>
        <div className="card-head"><h3>{t('Districts')}</h3><span className="spacer" /><Button size="sm" icon={Plus} onClick={() => setModal('district')}>{t('Add district')}</Button></div>
        <div className="card-body small">
          <p className="muted" style={{ marginBottom: 8 }}>{t('Used for district performance ranking. Citizens can pick one when reporting; administrators can set it on any complaint.')}</p>
          <div className="row wrap" style={{ gap: 6 }}>{meta.districts.map((d) => <span key={d.id} className="badge badge-outline">{d.name}</span>)}</div>
        </div>
      </section>
      <section className="card">
        <div className="card-head"><h3>{t('Official accounts')}</h3><span className="spacer" /><Button size="sm" icon={UserPlus} onClick={() => setModal('user')}>{t('Add official')}</Button></div>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>{t('Name')}</th><th>{t('Email')}</th><th>{t('Role')}</th><th>{t('Work ID')}</th><th>{t('Department')}</th></tr></thead>
          <tbody>{users.data?.map((u) => (
            <tr key={u.id} style={{ cursor: 'default' }}><td style={{ fontWeight: 600 }}>{u.name}</td><td className="muted">{u.email}</td><td>{u.role === 'staff' ? (u.staff_role === 'worker' ? 'Field worker' : 'Department manager') : ROLE[u.role]}{u.is_demo ? <span className="badge badge-demo" style={{ marginLeft: 6 }}>{t('Demo')}</span> : null}</td><td className="mono">{u.work_id || '—'}</td><td>{u.department_name || '—'}</td></tr>
          ))}</tbody>
        </table></div>
      </section>

      <FormModal open={modal === 'dept'} onClose={() => setModal(null)} title={t('Add department')} submitLabel="Create department"
        fields={[{ name: 'name', label: 'Name' }, { name: 'code', label: 'Short code', hint: 'Letters and numbers, e.g. PRK' }, { name: 'description', label: 'Description (optional)' }]}
        onSubmit={async (v) => { await api.post('/admin/departments', v); await reloadMeta(); toast.success(t('Department created')); }} />
      <FormModal open={modal === 'district'} onClose={() => setModal(null)} title={t('Add district')} submitLabel="Add district"
        fields={[{ name: 'name', label: 'District name' }]}
        onSubmit={async (v) => { await api.post('/admin/districts', v); await reloadMeta(); toast.success(t('District added')); }} />
      <FormModal open={modal === 'cat'} onClose={() => setModal(null)} title={t('Add category')} submitLabel="Create category"
        fields={[{ name: 'name', label: 'Name' }, { name: 'default_department_id', label: 'Suggested department', options: deptOptions }, { name: 'default_priority', label: 'Default priority', options: ['critical', 'high', 'medium', 'low'].map((p) => ({ value: p, label: p })) }]}
        onSubmit={async (v) => { await api.post('/admin/categories', v); await reloadMeta(); toast.success(t('Category created')); }} />
      <FormModal open={modal === 'user'} onClose={() => setModal(null)} title={t('Add official account')} submitLabel="Create account"
        fields={[{ name: 'name', label: 'Full name' }, { name: 'email', label: 'Email', type: 'email' }, { name: 'role', label: 'Role', options: [{ value: 'staff', label: 'Department official' }, { value: 'admin', label: 'Administrator' }] },
          { name: 'department_id', label: 'Department', options: deptOptions, show: (v) => v.role === 'staff' },
          { name: 'staff_role', label: 'Staff role', options: [{ value: 'manager', label: 'Department manager' }, { value: 'worker', label: 'Field worker' }], show: (v) => v.role === 'staff' },
          { name: 'work_id', label: 'Work ID', hint: 'e.g. WORK-1005', show: (v) => v.role === 'staff' && v.staff_role === 'worker' },
          { name: 'password', label: 'Temporary password', type: 'password', hint: 'At least 8 characters with letters and numbers' }]}
        onSubmit={async (v) => { await api.post('/admin/users', v); users.reload(true); reloadMeta(); toast.success(t('Account created')); }} />
    </>
  );
}
