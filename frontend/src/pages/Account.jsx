import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BellOff, CheckCheck, Upload, Trash2, CheckCircle2, Circle } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { useApi } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { ago, ROLE, date, initials } from '../lib/format.js';
import { Button, Empty, Field, Skeleton, useToast } from '../components/ui.jsx';

import { t } from '../lib/i18n.jsx';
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
        <div><h1>{t('Notifications')}</h1><p>{data ? `${data.unread} unread` : 'Loading…'}</p></div>
        <span className="spacer" />
        <Button icon={CheckCheck} disabled={!data?.unread} onClick={async () => { await api.post('/notifications/read-all'); reload(true); }}>{t('Mark all read')}</Button>
      </div>
      <div className="card">
        {!data && <div className="card-body stack-sm"><Skeleton h={44} /><Skeleton h={44} /><Skeleton h={44} /></div>}
        {data && !data.items.length && <Empty icon={BellOff} title={t('No notifications yet')}>{t('You will be notified when complaints you are involved in change.')}</Empty>}
        {data?.items.map((n) => (
          <button key={n.id} className="list-row" onClick={() => open(n)} style={{ width: '100%', border: 0, borderBottom: '1px solid var(--line)', background: n.read_at ? 'transparent' : 'var(--surface-2)', textAlign: 'left', cursor: 'pointer' }}>
            <span aria-hidden style={{ width: 8, height: 8, borderRadius: '50%', background: n.read_at ? 'transparent' : 'var(--accent)', flex: 'none' }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: n.read_at ? 500 : 650 }}>{n.title}{!n.read_at && <span className="sr-only"> {t('(unread)')}</span>}</div>
              <div className="small muted" style={{ overflowWrap: 'anywhere' }}>{n.body}</div>
            </div>
            <span className="small muted nowrap">{ago(n.created_at)}</span>
          </button>
        ))}
      </div>
    </>
  );
}

const fromUser = (u) => ({ name: u.name, phone: u.phone || '', locality: u.locality || '', preferred_language: u.preferred_language || 'en', currentPassword: '', newPassword: '' });

function validateProfile(f) {
  const e = {};
  if (f.name.trim().length < 2) e.name = 'Enter your full name';
  if (f.phone.trim() && !/^\+?[0-9][0-9\s-]{6,18}$/.test(f.phone.trim())) e.phone = 'Use digits, spaces, + or - (e.g. +91 98450 12345)';
  if (f.locality.length > 120) e.locality = 'Keep it under 120 characters';
  if (f.newPassword && (f.newPassword.length < 8 || !/[A-Za-z]/.test(f.newPassword) || !/\d/.test(f.newPassword))) e.password = 'At least 8 characters with letters and numbers';
  if (f.newPassword && !f.currentPassword) e.currentPassword = 'Enter your current password to change it';
  return e;
}

export function Profile() {
  const { user, meta, setUser } = useAuth();
  const toast = useToast();
  const [form, setForm] = useState(fromUser(user));
  const [err, setErr] = useState({});
  const [busy, setBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const fileRef = useRef(null);
  const dirty = JSON.stringify(form) !== JSON.stringify(fromUser(user));
  const checks = [['Name', !!user.name], ['Phone', !!user.phone], ['Profile photo', !!user.avatar_url], ['Locality', !!user.locality], ['Language', !!user.preferred_language]];
  const pct = Math.round((checks.filter((c) => c[1]).length / checks.length) * 100);

  const save = async (e) => {
    e.preventDefault();
    const v = validateProfile(form);
    setErr(v);
    if (Object.keys(v).length) return;
    setBusy(true);
    try {
      const r = await api.patch('/auth/me', { name: form.name.trim(), phone: form.phone.trim(), locality: form.locality.trim(), preferred_language: form.preferred_language,
        ...(form.newPassword ? { currentPassword: form.currentPassword, newPassword: form.newPassword } : {}) });
      setUser(r.user); setForm(fromUser(r.user));
      toast.success(t('Profile saved'), form.newPassword ? 'Your password was changed.' : undefined);
    } catch (x) { setErr({ [x.details?.field || 'name']: x.message }); toast.error(t('Could not save'), x.message); } finally { setBusy(false); }
  };
  const uploadPhoto = async (file) => {
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) { toast.error(t('Unsupported image'), t('Use JPG, PNG or WEBP.')); return; }
    if (file.size > 2 * 1024 * 1024) { toast.error(t('Image too large'), t('Profile photos must be 2 MB or smaller.')); return; }
    const fd = new FormData();
    fd.append('avatar', file);
    setPhotoBusy(true);
    try { const r = await api.upload('/auth/me/avatar', fd); setUser(r.user); toast.success(t('Profile photo updated')); }
    catch (x) { toast.error(t('Upload failed'), x.message); } finally { setPhotoBusy(false); }
  };
  const removePhoto = async () => {
    setPhotoBusy(true);
    try { const r = await api.del('/auth/me/avatar'); setUser(r.user); toast.success(t('Profile photo removed')); }
    catch (x) { toast.error(t('Could not remove'), x.message); } finally { setPhotoBusy(false); }
  };
  const bind = (k) => ({ id: k, value: form[k], onChange: (e) => { setForm({ ...form, [k]: e.target.value }); if (err[k]) setErr({ ...err, [k]: undefined }); } });

  return (
    <>
      <div className="page-head"><div><h1>{t('Profile')}</h1><p>{ROLE[user.role]}{user.department_name ? ` · ${user.department_name}` : ''} · member since {date(user.created_at)}</p></div></div>
      <div className="detail-grid">
        <form onSubmit={save} className="card card-pad stack" noValidate>
          <div className="row wrap" style={{ gap: 16 }}>
            <span className="avatar-lg" aria-hidden>{user.avatar_url ? <img src={user.avatar_url} alt="" /> : initials(user.name)}</span>
            <div className="stack-sm">
              <b>{t('Profile photo')}</b>
              <span className="small muted">{t('JPG, PNG or WEBP, up to 2 MB. Visible to you and administrators.')}</span>
              <div className="row">
                <Button size="sm" icon={Upload} loading={photoBusy} onClick={() => fileRef.current.click()}>{user.avatar_url ? 'Change photo' : 'Upload photo'}</Button>
                {user.avatar_url && <Button size="sm" variant="ghost" icon={Trash2} disabled={photoBusy} onClick={removePhoto}>{t('Remove')}</Button>}
                <input ref={fileRef} type="file" hidden accept="image/jpeg,image/png,image/webp" onChange={(e) => { uploadPhoto(e.target.files[0]); e.target.value = ''; }} />
              </div>
            </div>
          </div>
          <hr className="divider" style={{ margin: 0 }} />
          <div className="grid-2">
            <Field label={t('Full name')} htmlFor="name" error={err.name}><input className="input" autoComplete="name" {...bind('name')} /></Field>
            <Field label={t('Email')} hint={t('Email is your sign-in ID and can’t be changed here.')}><input className="input" value={user.email} disabled /></Field>
            <Field label={t('Phone')} htmlFor="phone" error={err.phone}><input className="input" type="tel" autoComplete="tel" {...bind('phone')} /></Field>
            <Field label={t('Locality / area')} htmlFor="locality" error={err.locality} hint={t('e.g. Vidyanagar, Davanagere')}><input className="input" {...bind('locality')} /></Field>
            <Field label={t('Preferred language')} htmlFor="preferred_language" hint={t('Used for voice input and assistant replies.')}>
              <select className="select" {...bind('preferred_language')}>
                {meta?.languages.map((l) => <option key={l.code} value={l.code}>{l.native} ({l.label})</option>)}
              </select>
            </Field>
            <Field label={t('Role')}><input className="input" value={ROLE[user.role]} disabled /></Field>
          </div>
          <hr className="divider" style={{ margin: 0 }} />
          <div className="eyebrow">{t('Change password')}</div>
          <div className="grid-2">
            <Field label={t('Current password')} htmlFor="currentPassword" error={err.currentPassword}><input className="input" type="password" autoComplete="current-password" {...bind('currentPassword')} /></Field>
            <Field label={t('New password')} htmlFor="newPassword" error={err.password} hint={t('Leave blank to keep your current password')}><input className="input" type="password" autoComplete="new-password" {...bind('newPassword')} /></Field>
          </div>
          <div className="row">
            <Button type="submit" variant="primary" loading={busy} disabled={!dirty}>{t('Save changes')}</Button>
            <Button disabled={!dirty || busy} onClick={() => { setForm(fromUser(user)); setErr({}); }}>{t('Cancel')}</Button>
            {dirty && <span className="small muted">{t('Unsaved changes')}</span>}
          </div>
        </form>
        <aside className="card card-pad stack-sm" style={{ position: 'sticky', top: 80 }}>
          <b>Profile completion · {pct}%</b>
          <div className="meter"><i style={{ width: `${pct}%` }} /></div>
          <ul className="small" style={{ margin: 0, paddingLeft: 0, listStyle: 'none', display: 'grid', gap: 6 }}>
            {checks.map(([k, ok]) => <li key={k} className="row" style={{ color: ok ? 'var(--good)' : 'var(--ink-3)' }}>{ok ? <CheckCircle2 size={14} aria-hidden /> : <Circle size={14} aria-hidden />}{k}</li>)}
          </ul>
          <p className="small muted">{t('A phone number and locality help officials contact you about your reports.')}</p>
        </aside>
      </div>
    </>
  );
}
