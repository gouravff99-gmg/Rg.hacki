import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, ShieldCheck, Building2, UserRound } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { Brand } from '../components/Shell.jsx';
import { Button, Field } from '../components/ui.jsx';

// Seeded demo accounts (documented in README). Only shown to make live judging fast.
const DEMO = [
  { label: 'Citizen', who: 'Asha Rao', email: 'citizen@civitrace.demo', password: 'Citizen@2026', icon: UserRound },
  { label: 'Administrator', who: 'Meera Iyer', email: 'admin@civitrace.demo', password: 'Admin@2026', icon: ShieldCheck },
  { label: 'Roads department', who: 'Ravi Kumar', email: 'roads@civitrace.demo', password: 'Staff@2026', icon: Building2 },
];

function Art() {
  return (
    <div className="auth-art">
      <Brand />
      <h2>Every complaint deserves <em>accountability.</em></h2>
      <p>Report a civic issue in under a minute, follow each official action on a public timeline, and see proof when it is fixed.</p>
    </div>
  );
}

export function Login() {
  const { login } = useAuth();
  const nav = useNavigate();
  const [form, setForm] = useState({ email: '', password: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e, creds = form) => {
    e?.preventDefault();
    setErr(''); setBusy(true);
    try { await login(creds.email, creds.password); nav('/app'); } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <div className="auth">
      <Art />
      <div className="auth-form">
        <form onSubmit={submit} className="stack page-enter" noValidate>
          <div>
            <div className="eyebrow">Welcome back</div>
            <h1 className="display" style={{ fontSize: 40, marginTop: 6 }}>Sign in</h1>
          </div>
          <Field label="Email" htmlFor="email"><input id="email" className="input" type="email" autoComplete="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Password" htmlFor="password" error={err}><input id="password" className="input" type="password" autoComplete="current-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
          <Button type="submit" variant="primary" size="lg" loading={busy} disabled={!form.email || !form.password}>Sign in <ArrowRight className="nudge" aria-hidden /></Button>
          <p className="small muted">New here? <Link to="/register" style={{ fontWeight: 600, color: 'var(--ink)' }}>Create a citizen account</Link></p>
          <div>
            <div className="eyebrow" style={{ marginBottom: 8 }}>Demo accounts</div>
            <div className="demo-creds">
              {DEMO.map((d) => (
                <button type="button" key={d.email} onClick={() => { setForm(d); submit(null, d); }} disabled={busy}>
                  <d.icon size={16} aria-hidden />
                  <span style={{ flex: 1 }}><b style={{ fontWeight: 600 }}>{d.label}</b> <span className="muted">· {d.who}</span></span>
                  <span className="mono muted">{d.email}</span>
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
          <div>
            <div className="eyebrow">Citizen account</div>
            <h1 className="display" style={{ fontSize: 40, marginTop: 6 }}>Create your account</h1>
          </div>
          <Field label="Full name" htmlFor="name" error={errs.name}><input className="input" autoComplete="name" {...bind('name')} /></Field>
          <Field label="Email" htmlFor="email" error={errs.email}><input className="input" type="email" autoComplete="email" {...bind('email')} /></Field>
          <Field label="Phone (optional)" htmlFor="phone" error={errs.phone}><input className="input" type="tel" autoComplete="tel" {...bind('phone')} /></Field>
          <Field label="Password" htmlFor="password" error={errs.password || errs.form} hint="At least 8 characters, letters and numbers"><input className="input" type="password" autoComplete="new-password" {...bind('password')} /></Field>
          <Button type="submit" variant="primary" size="lg" loading={busy}>Create account <ArrowRight className="nudge" aria-hidden /></Button>
          <p className="small muted">Already registered? <Link to="/login" style={{ fontWeight: 600, color: 'var(--ink)' }}>Sign in</Link></p>
        </form>
      </div>
    </div>
  );
}
