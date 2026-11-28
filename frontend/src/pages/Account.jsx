import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BellOff, CheckCheck } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { useApi } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { ago, ROLE, date } from '../lib/format.js';
import { Button, Empty, Field, Skeleton, useToast } from '../components/ui.jsx';

export function Notifications() {
  const { data, reload } = useApi('/notifications?limit=100', { interval: 20000 });
  const nav = useNavigate();
  const open = async (n) => {
    if (!n.read_at) await api.post(`/notifications/${n.id}/read`).catch(() => {});
    if (n.code) nav(`/app/complaints/${n.code}`); else reload(true);
  };
  return (
    <>
      <div className="page-head">
        <div><h1>Notifications</h1><p>{data ? `${data.unread} unread` : 'Loading…'}</p></div>
        <span className="spacer" />
        <Button icon={CheckCheck} disabled={!data?.unread} onClick={async () => { await api.post('/notifications/read-all'); reload(true); }}>Mark all read</Button>
      </div>
      <div className="card">
        {!data && <div className="card-body stack-sm"><Skeleton h={44} /><Skeleton h={44} /><Skeleton h={44} /></div>}
        {data && !data.items.length && <Empty icon={BellOff} title="No notifications yet">You will be notified when complaints you are involved in change.</Empty>}
        {data?.items.map((n) => (
          <button key={n.id} className="list-row" onClick={() => open(n)} style={{ width: '100%', border: 0, borderBottom: '1px solid var(--line)', background: n.read_at ? 'transparent' : 'var(--surface-2)', textAlign: 'left', cursor: 'pointer' }}>
            <span aria-hidden style={{ width: 8, height: 8, borderRadius: '50%', background: n.read_at ? 'transparent' : 'var(--accent)', flex: 'none' }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: n.read_at ? 500 : 650 }}>{n.title}{!n.read_at && <span className="sr-only"> (unread)</span>}</div>
              <div className="small muted" style={{ overflowWrap: 'anywhere' }}>{n.body}</div>
            </div>
            <span className="small muted nowrap">{ago(n.created_at)}</span>
          </button>
        ))}
      </div>
    </>
  );
}

export function Profile() {
  const { user, setUser } = useAuth();
  const toast = useToast();
  const [form, setForm] = useState({ name: user.name, phone: user.phone || '', currentPassword: '', newPassword: '' });
  const [err, setErr] = useState({});
  const [busy, setBusy] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true); setErr({});
    try {
      const r = await api.patch('/auth/me', { ...form, newPassword: form.newPassword || undefined });
      setUser(r.user); setForm({ ...form, currentPassword: '', newPassword: '' });
      toast.success('Profile saved');
    } catch (x) { setErr({ [x.details?.field || 'name']: x.message }); } finally { setBusy(false); }
  };
  const bind = (k) => ({ id: k, value: form[k], onChange: (e) => setForm({ ...form, [k]: e.target.value }) });
  return (
    <>
      <div className="page-head"><div><h1>Profile</h1><p>{ROLE[user.role]}{user.department_name ? ` · ${user.department_name}` : ''} · member since {date(user.created_at)}</p></div></div>
      <form onSubmit={save} className="card card-pad stack" style={{ maxWidth: 560 }} noValidate>
        <Field label="Email"><input className="input" value={user.email} disabled /></Field>
        <Field label="Full name" htmlFor="name" error={err.name}><input className="input" {...bind('name')} /></Field>
        <Field label="Phone" htmlFor="phone" error={err.phone}><input className="input" type="tel" {...bind('phone')} /></Field>
        <hr className="divider" />
        <div className="eyebrow">Change password</div>
        <Field label="Current password" htmlFor="currentPassword" error={err.currentPassword}><input className="input" type="password" autoComplete="current-password" {...bind('currentPassword')} /></Field>
        <Field label="New password" htmlFor="newPassword" error={err.password} hint="Leave blank to keep your current password"><input className="input" type="password" autoComplete="new-password" {...bind('newPassword')} /></Field>
        <div><Button type="submit" variant="primary" loading={busy}>Save changes</Button></div>
      </form>
    </>
  );
}
