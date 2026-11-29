import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, ShieldCheck, Building2, UserRound, HardHat } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { Brand } from '../components/Shell.jsx';
import { Button, Field } from '../components/ui.jsx';

import { t, LanguageSwitcher } from '../lib/i18n.jsx';
import { TextSize } from '../components/TextSize.jsx';
// DEMO credentials for the seeded demo environment only (documented in README). Not real accounts.
const DEMO = {
  citizen: [{ label: 'Citizen', who: 'Asha Rao', email: 'citizen@civitrace.demo', password: 'Citizen@2026', icon: UserRound }],
  manager: [{ label: 'Roads department manager', who: 'Ravi Kumar', email: 'roads@civitrace.demo', password: 'Staff@2026', icon: Building2 }],
  admin: [{ label: 'Administrator', who: 'Meera Iyer', email: 'admin@civitrace.demo', password: 'Admin@2026', icon: ShieldCheck }],
  worker: [
    { label: 'Field worker', who: 'Ramesh Kumar', work_id: 'WORK-1001', password: 'Worker@2026', icon: HardHat },
    { label: 'Field worker', who: 'Suresh Patil', work_id: 'WORK-1002', password: 'Worker@2026', icon: HardHat },
  ],
};
// One sign-in option per role; the server checks the account matches the chosen option.
const ROLES = [['citizen', 'Citizen', UserRound], ['manager', 'Department manager', Building2], ['worker', 'Field worker', HardHat], ['admin', 'Admin', ShieldCheck]];

function Art() {
  return (
    <div className="auth-art">
      <Brand />
      <h2>{t('Every complaint deserves')} <em>{t('accountability.')}</em></h2>
      <p>{t('Report a civic issue in under a minute, follow each official action on a public timeline, and see proof when it is fixed.')}</p>
    </div>
  );
}

export function Login() {
  const { login } = useAuth();
  const nav = useNavigate();
  const [role, setRole] = useState('citizen');
  const [form, setForm] = useState({ email: '', work_id: '', password: '' });
  const worker = role === 'worker';
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e, creds = form) => {
    e?.preventDefault();
    setErr(''); setBusy(true);
    try { await login(creds.email, creds.password, creds.work_id || (worker ? form.work_id : undefined), role); nav('/app'); } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <div className="auth">
      <Art />
      <div className="auth-form">
        <form onSubmit={submit} className="stack page-enter" noValidate>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}><TextSize /><LanguageSwitcher compact /></div>
          <div>
            <div className="eyebrow">{t('Welcome back')}</div>
            <h1 className="display" style={{ fontSize: '2.5rem', marginTop: 6 }}>{t('Sign in')}</h1>
          </div>
          <div className="seg" role="radiogroup" aria-label={t('Sign in as')}>
            {ROLES.map(([k, label, Icon]) => <button key={k} type="button" role="radio" aria-checked={role === k} onClick={() => { setRole(k); setErr(''); }}><Icon size={14} aria-hidden /> {t(label)}</button>)}
          </div>
          {worker
            ? <Field label={t('Work ID')} htmlFor="work_id" hint={t('The Work ID issued by your department, e.g. WORK-1001')}><input id="work_id" className="input" autoComplete="username" required value={form.work_id} onChange={(e) => setForm({ ...form, work_id: e.target.value })} /></Field>
            : <Field label={t('Email')} htmlFor="email"><input id="email" className="input" type="email" autoComplete="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>}
          <Field label={t('Password')} htmlFor="password" error={err}><input id="password" className="input" type="password" autoComplete="current-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
          <Button type="submit" variant="primary" size="lg" loading={busy} disabled={!(worker ? form.work_id : form.email) || !form.password}>{worker ? t('Sign in as field worker') : t('Sign in')} <ArrowRight className="nudge" aria-hidden /></Button>
          <p className="small muted">{t('New here?')} <Link to="/register" style={{ fontWeight: 600, color: 'var(--ink)' }}>{t('Create a citizen account')}</Link></p>
          <div>
            <div className="eyebrow" style={{ marginBottom: 8 }}>{t('Demo credentials')} <span className="badge badge-demo">{t('Demo environment only')}</span></div>
            <div className="demo-creds">
              {DEMO[role].map((d) => (
                <button type="button" key={d.email || d.work_id} onClick={() => { setForm({ email: '', work_id: '', ...d }); submit(null, d); }} disabled={busy}>
                  <d.icon size={16} aria-hidden />
                  <span style={{ flex: 1 }}><b style={{ fontWeight: 600 }}>{t(d.label)}</b> <span className="muted">· {d.who}</span></span>
                  <span className="mono muted">{d.email || d.work_id}</span>
                </button>
              ))}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

export function Register() {
  const { register } = useAuth();
  const nav = useNavigate();
  const [form, setForm] = useState({ name: '', email: '', phone: '', password: '' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const validate = () => {
    const e = {};
    if (form.name.trim().length < 2) e.name = 'Enter your full name';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(form.email)) e.email = 'Enter a valid email address';
    if (form.password.length < 8 || !/[A-Za-z]/.test(form.password) || !/\d/.test(form.password)) e.password = 'At least 8 characters with letters and numbers';
    return e;
  };
  const submit = async (ev) => {
    ev.preventDefault();
    const e = validate();
    setErrs(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try { await register(form); nav('/app'); } catch (x) { setErrs({ [x.details?.field || 'form']: x.message }); } finally { setBusy(false); }
  };
  const bind = (k) => ({ id: k, value: form[k], onChange: (e) => setForm({ ...form, [k]: e.target.value }) });
  return (
    <div className="auth">
      <Art />
      <div className="auth-form">
        <form onSubmit={submit} className="stack page-enter" noValidate>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}><TextSize /><LanguageSwitcher compact /></div>
          <div>
            <div className="eyebrow">{t('Citizen account')}</div>
            <h1 className="display" style={{ fontSize: '2.5rem', marginTop: 6 }}>{t('Create your account')}</h1>
          </div>
          <Field label={t('Full name')} htmlFor="name" error={errs.name}><input className="input" autoComplete="name" {...bind('name')} /></Field>
          <Field label={t('Email')} htmlFor="email" error={errs.email}><input className="input" type="email" autoComplete="email" {...bind('email')} /></Field>
          <Field label={t('Phone (optional)')} htmlFor="phone" error={errs.phone}><input className="input" type="tel" autoComplete="tel" {...bind('phone')} /></Field>
          <Field label={t('Password')} htmlFor="password" error={errs.password || errs.form} hint={t('At least 8 characters, letters and numbers')}><input className="input" type="password" autoComplete="new-password" {...bind('password')} /></Field>
          <Button type="submit" variant="primary" size="lg" loading={busy}>{t('Create account')} <ArrowRight className="nudge" aria-hidden /></Button>
          <p className="small muted">{t('Already registered?')} <Link to="/login" style={{ fontWeight: 600, color: 'var(--ink)' }}>{t('Sign in')}</Link></p>
        </form>
      </div>
    </div>
  );
}
