import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, LocateFixed, ArrowRight, Info, MapPin } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { api } from '../lib/api.js';
import { Button, Field, CopyId, useToast } from '../components/ui.jsx';
import { FileDrop } from '../components/Complaints.jsx';
import { LocationPicker } from '../components/MapView.jsx';

const EMPTY = { title: '', description: '', category_id: '', address: '' };

export default function NewComplaint() {
  const { meta } = useAuth();
  const toast = useToast();
  const [form, setForm] = useState(EMPTY);
  const [pin, setPin] = useState(null);
  const [files, setFiles] = useState([]);
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [locating, setLocating] = useState(false);
  const [done, setDone] = useState(null);

  const validate = () => {
    const e = {};
    if (form.title.trim().length < 8) e.title = 'Give a short, specific title (at least 8 characters)';
    if (form.description.trim().length < 20) e.description = 'Describe the issue in at least 20 characters';
    if (!form.category_id) e.category_id = 'Choose the category that fits best';
    if (form.address.trim().length < 3) e.address = 'Enter a street, landmark or area';
    return e;
  };

  const locate = () => {
    if (!navigator.geolocation) return toast.error('Location unavailable', 'Your browser does not support geolocation.');
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (p) => { setPin({ lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6) }); setLocating(false); },
      (err) => { setLocating(false); toast.error('Could not get your location', err.message || 'Place the pin on the map instead.'); },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  const submit = async (ev) => {
    ev.preventDefault();
    const e = validate();
    setErrs(e);
    if (Object.keys(e).length) { document.getElementById(Object.keys(e)[0])?.focus(); return; }
    const fd = new FormData();
    Object.entries(form).forEach(([k, v]) => fd.append(k, v.trim ? v.trim() : v));
    if (pin) { fd.append('lat', pin.lat); fd.append('lng', pin.lng); }
    files.forEach((f) => fd.append('files', f));
    setBusy(true); setProgress(0);
    try {
      const r = await api.upload('/complaints', fd, setProgress);
      setDone(r);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (x) {
      if (x.details?.field) setErrs({ [x.details.field]: x.message });
      toast.error('Submission failed', x.message);
    } finally { setBusy(false); }
  };

  if (done) {
    return (
      <div className="card card-pad" style={{ maxWidth: 620, margin: '24px auto', textAlign: 'center' }}>
        <div className="stack" style={{ justifyItems: 'center' }}>
          <div className="success-mark"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12.5l4.5 4.5L19 7.5" /></svg></div>
          <div className="eyebrow">Complaint received</div>
          <h1 className="display" style={{ fontSize: 34 }}>Thank you. Your report is on record.</h1>
          <p className="muted">Keep this reference. You can use it to track progress, and you will be notified at each step.</p>
          <div className="big-code">{done.code}</div>
          <CopyId code={done.code} />
          {done.duplicates > 0 && <div className="notice info"><Info aria-hidden /><span>A similar complaint may already exist nearby. An administrator will review it; your report stays open either way.</span></div>}
          <div className="row wrap" style={{ justifyContent: 'center', marginTop: 8 }}>
            <Link to={`/app/complaints/${done.code}`} className="btn btn-primary">Track this complaint <ArrowRight className="nudge" aria-hidden /></Link>
            <Button onClick={() => { setDone(null); setForm(EMPTY); setFiles([]); setPin(null); }}>Report another</Button>
          </div>
        </div>
      </div>
    );
  }

  const bind = (k) => ({ id: k, value: form[k], onChange: (e) => { setForm({ ...form, [k]: e.target.value }); if (errs[k]) setErrs({ ...errs, [k]: undefined }); } });
  const selected = meta?.categories.find((c) => String(c.id) === form.category_id);

  return (
    <form onSubmit={submit} noValidate>
      <div className="page-head">
        <div><h1>Report a civic issue</h1><p>Clear details and a photo help officials act faster.</p></div>
      </div>
      <div className="detail-grid">
        <div className="stack">
          <section className="card card-pad stack">
            <div className="eyebrow">1 · What is the issue?</div>
            <Field label="Title" htmlFor="title" error={errs.title} hint={`${form.title.length}/120`}>
              <input className="input" maxLength={120} placeholder="e.g. Deep pothole outside the bus stop on 11th Main" {...bind('title')} />
            </Field>
            <Field label="Category" htmlFor="category_id" error={errs.category_id} hint={selected?.default_department_name ? `Usually handled by ${selected.default_department_name}` : undefined}>
              <select className="select" {...bind('category_id')}>
                <option value="">Select a category</option>
                {meta?.categories.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
            <Field label="Description" htmlFor="description" error={errs.description} hint="What did you see, since when, and who is affected?">
              <textarea className="textarea" maxLength={4000} rows={5} {...bind('description')} />
            </Field>
          </section>
          <section className="card card-pad stack">
            <div className="eyebrow">2 · Where is it?</div>
            <Field label="Address or landmark" htmlFor="address" error={errs.address}>
              <input className="input" placeholder="Street, area or nearby landmark" maxLength={240} {...bind('address')} />
            </Field>
            <div className="row wrap">
              <span className="label">Map pin <span className="muted" style={{ fontWeight: 400 }}>(optional, improves routing and duplicate detection)</span></span>
              <span className="spacer" />
              <Button size="sm" icon={LocateFixed} loading={locating} onClick={locate}>Use my location</Button>
              {pin && <Button size="sm" variant="ghost" onClick={() => setPin(null)}>Clear pin</Button>}
            </div>
            <LocationPicker value={pin} onChange={setPin} />
            <div className="small muted row"><MapPin size={14} aria-hidden />{pin ? `${pin.lat}, ${pin.lng}` : 'Click the map to drop a pin.'}</div>
          </section>
          <section className="card card-pad stack">
            <div className="eyebrow">3 · Evidence</div>
            <FileDrop files={files} onChange={setFiles} />
            {errs.files && <span className="small" role="alert" style={{ color: 'var(--critical)' }}>{errs.files}</span>}
          </section>
        </div>
        <aside className="card card-pad stack" style={{ position: 'sticky', top: 80 }}>
          <h3>Before you submit</h3>
          <ul className="small muted" style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6 }}>
            <li>You will get a unique complaint ID immediately.</li>
            <li>An administrator reviews it and routes it to a department.</li>
            <li>Every status change is recorded on your timeline.</li>
            <li>Only you and the responsible officials can see your report.</li>
          </ul>
          {busy && files.length > 0 && <div className="progress" aria-label="Upload progress"><i style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
          <Button type="submit" variant="accent" size="lg" loading={busy} icon={Check}>Submit complaint</Button>
        </aside>
      </div>
    </form>
  );
}
