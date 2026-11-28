import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check, LocateFixed, ArrowRight, Info, MapPin, Sparkles, PencilLine, RefreshCw, Users, AlertTriangle, ListChecks, Building2, Crosshair, X,
} from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { api } from '../lib/api.js';
import { useCurrentPosition } from '../lib/device.js';
import { Button, Field, CopyId, useToast, Priority, StatusBadge } from '../components/ui.jsx';
import { FileDrop, appendFiles } from '../components/Complaints.jsx';
import { LocationPicker } from '../components/MapView.jsx';
import { VoiceInput } from '../components/Capture.jsx';

const EMPTY = { title: '', description: '', category_id: '', address: '', district_id: '' };
const fmtCoord = (p) => `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`;

/** Appends a recognised phrase to text; removes discarded phrases from the end on cancel. */
const appendPhrase = (text, phrase) => (text.trim() ? `${text.trimEnd()} ${phrase}` : phrase);
const removePhrases = (text, phrases) => phrases.reduceRight((t, p) => { const i = t.lastIndexOf(p); return i < 0 ? t : (t.slice(0, i) + t.slice(i + p.length)).replace(/\s+$/, ''); }, text);

function LocationSection({ address, setAddress, addressError, pin, setPin }) {
  const gps = useCurrentPosition();
  // GPS becomes the default complaint location, unless the citizen has placed the pin manually.
  useEffect(() => {
    if (gps.position && (!pin || pin.source === 'gps')) setPin({ ...gps.position, source: 'gps' });
  }, [gps.position]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="card card-pad stack">
      <div className="eyebrow">Where is it?</div>
      <Field label="Address or landmark" htmlFor="address" error={addressError}>
        <input id="address" className="input" placeholder="Street, area or nearby landmark" maxLength={240} value={address} onChange={(e) => setAddress(e.target.value)} />
      </Field>
      <div className="geo-status" role="status">
        <Crosshair size={16} aria-hidden />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="small" style={{ fontWeight: 600 }}>Your current location (GPS)</div>
          {gps.status === 'ok' && <div className="small mono">{fmtCoord(gps.position)} <span className="muted">· ±{gps.position.accuracy} m</span></div>}
          {gps.status === 'locating' && <div className="small muted">Locating… your browser may ask for permission.</div>}
          {gps.status === 'error' && <div className="small" style={{ color: 'var(--critical)' }}>{gps.error}</div>}
          {gps.status === 'idle' && <div className="small muted">{gps.supported ? 'Allow location access to use your current position as the complaint location. Nothing is tracked.' : 'Location is unavailable here (needs HTTPS or localhost). Place the pin on the map.'}</div>}
        </div>
        {gps.supported && <Button size="sm" icon={gps.status === 'ok' ? RefreshCw : LocateFixed} loading={gps.status === 'locating'} onClick={gps.request}>{gps.status === 'ok' ? 'Refresh GPS' : 'Use my current location'}</Button>}
      </div>
      <LocationPicker value={pin} onChange={setPin} gps={gps.position} />
      <div className="row wrap small">
        <MapPin size={14} aria-hidden style={{ color: 'var(--accent)' }} />
        {pin ? <span><b>Complaint location:</b> <span className="mono">{fmtCoord(pin)}</span> · {pin.source === 'gps' ? 'from your current GPS position' : 'set manually on the map'}</span>
          : <span className="muted">No complaint pin yet. Click the map to place one (optional, but it helps routing and duplicate detection).</span>}
        <span className="spacer" />
        {pin?.source === 'manual' && gps.position && <Button size="sm" variant="ghost" icon={LocateFixed} onClick={() => setPin({ ...gps.position, source: 'gps' })}>Move pin to my GPS</Button>}
        {pin && <Button size="sm" variant="ghost" icon={X} onClick={() => setPin(null)}>Clear pin</Button>}
      </div>
    </section>
  );
}

function SimilarReports({ items, onConfirmed }) {
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  if (!items?.length) return null;
  const confirm = async (c) => {
    setBusy(c.code);
    try { const r = await api.post(`/complaints/${c.code}/confirm`, {}); onConfirmed(c.code, r.confirmations); toast.success('Thank you', `You confirmed ${c.code} is still unresolved.`); }
    catch (x) { toast.error('Could not confirm', x.message); } finally { setBusy(null); }
  };
  return (
    <section className="card card-pad stack-sm">
      <div className="row"><Users size={16} aria-hidden /><b>Similar open reports nearby</b></div>
      <p className="small muted">If one of these is the same problem, confirming it adds pressure on the existing complaint. You can still submit your own report.</p>
      {items.map((c) => (
        <div key={c.code} className="dup">
          <div className="row wrap"><span className="code-pill">{c.code}</span><StatusBadge status={c.status} /><span className="spacer" /><span className="small muted">{Math.round(c.score * 100)}% match</span></div>
          <div className="small" style={{ fontWeight: 600 }}>{c.title}</div>
          <div className="small muted">{c.reasons.join(' · ')}</div>
          <div className="row">
            <span className="small muted">{c.confirmations} citizen{c.confirmations === 1 ? '' : 's'} confirmed</span>
            <span className="spacer" />
            {c.mine ? <span className="small muted">Your own report</span>
              : c.confirmed_by_me ? <span className="small" style={{ color: 'var(--good)' }}>You confirmed this</span>
                : <Button size="sm" icon={Users} loading={busy === c.code} onClick={() => confirm(c)}>Still broken</Button>}
          </div>
        </div>
      ))}
    </section>
  );
}

export default function NewComplaint() {
  const { user, meta } = useAuth();
  const toast = useToast();
  const [mode, setMode] = useState('assist');
  const [lang, setLang] = useState(user.preferred_language || 'en');
  const [text, setText] = useState('');
  const [form, setForm] = useState(EMPTY);
  const [pin, setPin] = useState(null);
  const [files, setFiles] = useState([]);
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [done, setDone] = useState(null);
  const [ai, setAi] = useState(null); // { engine, notice, draft }
  const [deptChoice, setDeptChoice] = useState(''); // 'suggested' | 'admin'
  const [refine, setRefine] = useState('');
  const [similar, setSimilar] = useState([]);
  const language = meta?.languages.find((l) => l.code === lang) || { code: 'en', label: 'English', native: 'English', speech: 'en-IN' };

  const loadSimilar = (d) => api.post('/complaints/similar', { title: d.title, description: d.description, category_id: d.category_id, lat: pin?.lat, lng: pin?.lng })
    .then(setSimilar).catch(() => setSimilar([]));

  const understand = async (feedback) => {
    if (text.trim().length < 10) { setErrs({ text: 'Describe the problem in at least 10 characters' }); return; }
    setErrs({}); setBusy(true);
    try {
      const r = await api.post('/complaints/draft', { text: text.trim(), language: lang, address: form.address.trim() || undefined, hasPin: !!pin, ...(feedback ? { previous: ai.draft, feedback } : {}) });
      setAi(r); setDeptChoice(''); setRefine('');
      setForm((f) => ({ ...f, address: f.address || r.draft.location_text || '', district_id: f.district_id || (r.draft.district_id ? String(r.draft.district_id) : '') }));
      loadSimilar(r.draft);
    } catch (x) { toast.error('Could not process your description', `${x.message} You can use the form instead.`); }
    finally { setBusy(false); }
  };

  const send = async (fields, extra) => {
    const fd = new FormData();
    const all = { ...fields, ...extra };
    for (const [k, v] of Object.entries(all)) if (v !== undefined && v !== null && v !== '') fd.append(k, typeof v === 'string' ? v.trim() : v);
    if (pin) { fd.append('lat', pin.lat); fd.append('lng', pin.lng); }
    appendFiles(fd, files);
    setBusy(true); setProgress(0);
    try {
      setDone(await api.upload('/complaints', fd, setProgress));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (x) {
      if (x.details?.field) setErrs({ [x.details.field]: x.message });
      toast.error('Submission failed', x.message);
    } finally { setBusy(false); }
  };

  const confirmAndSubmit = () => {
    const d = ai.draft;
    const e = {};
    if (form.address.trim().length < 3) e.address = 'Add a street, landmark or area';
    if (!deptChoice) e.dept = 'Please confirm the department, or let the administrator decide';
    setErrs(e);
    if (Object.keys(e).length) return;
    send({ title: d.title, description: d.description, category_id: String(d.category_id), address: form.address, district_id: form.district_id }, {
      ai_assisted: 'true', original_text: text.trim(), input_language: lang, suggested_priority: d.priority,
      suggested_department_id: deptChoice === 'suggested' && d.department_id ? String(d.department_id) : undefined,
    });
  };

  const editDetails = () => {
    const d = ai.draft;
    setForm((f) => ({ ...f, title: d.title, description: d.description, category_id: String(d.category_id) }));
    setMode('form');
  };

  const submitForm = (ev) => {
    ev.preventDefault();
    const e = {};
    if (form.title.trim().length < 8) e.title = 'Give a short, specific title (at least 8 characters)';
    if (form.description.trim().length < 20) e.description = 'Describe the issue in at least 20 characters';
    if (!form.category_id) e.category_id = 'Choose the category that fits best';
    if (form.address.trim().length < 3) e.address = 'Enter a street, landmark or area';
    setErrs(e);
    if (Object.keys(e).length) { document.getElementById(Object.keys(e)[0])?.focus(); return; }
    const category = meta.categories.find((c) => String(c.id) === form.category_id);
    send(form, ai ? { ai_assisted: 'true', original_text: text.trim(), input_language: lang, suggested_priority: ai.draft.priority,
      suggested_department_id: deptChoice === 'suggested' && category?.default_department_id ? String(category.default_department_id) : undefined } : { input_language: lang });
  };

  if (done) {
    return (
      <div className="card card-pad" style={{ maxWidth: 620, margin: '24px auto', textAlign: 'center' }}>
        <div className="stack" style={{ justifyItems: 'center' }}>
          <div className="success-mark"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12.5l4.5 4.5L19 7.5" /></svg></div>
          <div className="eyebrow">Complaint received</div>
          <h1 className="display" style={{ fontSize: 34 }}>Thank you. Your report is on record.</h1>
          <p className="muted">Keep this reference. You will be notified at each step.</p>
          <div className="big-code">{done.code}</div>
          <CopyId code={done.code} />
          {done.duplicates > 0 && <div className="notice info"><Info aria-hidden /><span>A similar complaint may already exist nearby. An administrator will review it; your report stays open either way.</span></div>}
          <div className="row wrap" style={{ justifyContent: 'center', marginTop: 8 }}>
            <Link to={`/app/complaints/${done.code}`} className="btn btn-primary">Track this complaint <ArrowRight className="nudge" aria-hidden /></Link>
            <Button onClick={() => { setDone(null); setForm(EMPTY); setFiles([]); setPin(null); setText(''); setAi(null); setSimilar([]); setMode('assist'); }}>Report another</Button>
          </div>
        </div>
      </div>
    );
  }

  const bind = (k) => ({ id: k, value: form[k], onChange: (e) => { setForm({ ...form, [k]: e.target.value }); if (errs[k]) setErrs({ ...errs, [k]: undefined }); } });
  const selectedCat = meta?.categories.find((c) => String(c.id) === form.category_id);
  const d = ai?.draft;

  const languagePicker = (
    <div className="seg" role="radiogroup" aria-label="Complaint language">
      {meta?.languages.map((l) => <button key={l.code} type="button" role="radio" aria-checked={lang === l.code} onClick={() => setLang(l.code)}>{l.native}</button>)}
    </div>
  );

  return (
    <div>
      <div className="page-head">
        <div><h1>Report a civic issue</h1><p>Describe it in your own words, or fill the form yourself.</p></div>
        <span className="spacer" />
        <div className="seg" role="tablist" aria-label="Reporting mode">
          <button type="button" role="tab" aria-selected={mode === 'assist'} onClick={() => setMode('assist')}><Sparkles size={14} aria-hidden /> Assisted</button>
          <button type="button" role="tab" aria-selected={mode === 'form'} onClick={() => setMode('form')}><PencilLine size={14} aria-hidden /> Form</button>
        </div>
      </div>
      <div className="detail-grid">
        <div className="stack">
          {mode === 'assist' && !d && (
            <section className="card card-pad stack">
              <div className="row wrap"><div className="eyebrow">Describe the problem in your words</div><span className="spacer" />{languagePicker}</div>
              <Field label={`Your description (${language.label})`} htmlFor="text" error={errs.text} hint="What is wrong, where, since when, and who is affected. You can type or speak.">
                <textarea id="text" className="textarea" rows={6} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)}
                  placeholder={lang === 'kn' ? 'ಉದಾ: ನಮ್ಮ ರಸ್ತೆಯಲ್ಲಿ ದೊಡ್ಡ ಗುಂಡಿ ಇದೆ…' : lang === 'hi' ? 'उदा: हमारी सड़क पर बड़ा गड्ढा है…' : 'e.g. There is a big pothole on 1st Main near the bus stop since last week…'} />
              </Field>
              <VoiceInput lang={language.speech} langLabel={language.label} onText={(p) => setText((t) => appendPhrase(t, p))} onDiscard={(ps) => setText((t) => removePhrases(t, ps))} />
              <p className="small muted">
                {meta?.ai_engine === 'claude' ? 'Your description is processed by Claude (Anthropic) to draft a structured complaint. Nothing is submitted until you confirm.'
                  : 'The local assistant (rule-based, no AI service configured) will structure your description. Nothing is submitted until you confirm.'}
              </p>
            </section>
          )}

          {mode === 'assist' && d && (
            <section className="card card-pad stack review">
              <div className="row wrap">
                <h2 style={{ fontSize: 20 }}>Is this complaint correctly understood?</h2>
                <span className="spacer" />
                <span className="badge badge-outline">{ai.engine === 'claude' ? 'Drafted by Claude AI' : 'Drafted by local assistant'}</span>
              </div>
              {ai.notice && <div className="notice"><AlertTriangle aria-hidden /><span>{ai.notice}</span></div>}
              <dl className="kv" style={{ margin: 0 }}>
                <dt>Title</dt><dd>{d.title}</dd>
                <dt>Description</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{d.description}</dd>
                {d.user_language_summary && <><dt>In {language.label}</dt><dd><b>{d.user_language_summary.title}</b><div>{d.user_language_summary.description}</div></dd></>}
                <dt>Category</dt><dd>{d.category_name}</dd>
                <dt>Suggested priority</dt><dd><Priority value={d.priority} /> <span className="small muted">(final priority is set by the administration)</span></dd>
                <dt>Location</dt><dd>{form.address || d.location_text || <span className="muted">Not given</span>}{pin && <div className="small mono muted">{fmtCoord(pin)}</div>}</dd>
                <dt>District</dt><dd>
                  <select className="select select-sm" value={form.district_id} onChange={(e) => setForm({ ...form, district_id: e.target.value })} aria-label="District">
                    <option value="">Not sure</option>
                    {meta?.districts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                </dd>
              </dl>
              {d.details?.length > 0 && <div><span className="label">Relevant details</span><ul className="small" style={{ margin: '4px 0 0', paddingLeft: 18 }}>{d.details.map((x) => <li key={x}>{x}</li>)}</ul></div>}
              {(d.missing_information?.length > 0 || d.clarifying_questions?.length > 0) && (
                <div className="notice"><ListChecks aria-hidden /><div>
                  <b>Please clarify if you can</b>
                  <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{[...d.missing_information, ...d.clarifying_questions].map((x) => <li key={x}>{x}</li>)}</ul>
                  <div className="small">Add these to your description and use “Refine”, or edit the details directly.</div>
                </div></div>
              )}
              <details><summary className="small muted">Your original words</summary><p className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 6 }}>{text}</p></details>

              <fieldset className={`dept-confirm${errs.dept ? ' invalid' : ''}`}>
                <legend className="label"><Building2 size={14} aria-hidden /> Department</legend>
                {d.department_id ? (
                  <label className="check"><input type="radio" name="dept" checked={deptChoice === 'suggested'} onChange={() => setDeptChoice('suggested')} />Yes, this should go to <b>{d.department_name}</b></label>
                ) : <p className="small muted">No department is mapped to this category.</p>}
                <label className="check"><input type="radio" name="dept" checked={deptChoice === 'admin'} onChange={() => setDeptChoice('admin')} />Not sure — let the administrator decide</label>
                {errs.dept && <span className="small" role="alert" style={{ color: 'var(--critical)' }}>{errs.dept}</span>}
              </fieldset>

              <div className="stack-sm">
                <label className="label" htmlFor="refine">Something wrong? Tell the assistant what to change</label>
                <div className="row">
                  <input id="refine" className="input" value={refine} onChange={(e) => setRefine(e.target.value)} placeholder="e.g. It is a drainage problem, not a road problem" />
                  <Button icon={RefreshCw} loading={busy} disabled={refine.trim().length < 2} onClick={() => understand(refine.trim())}>Refine</Button>
                </div>
              </div>
              {errs.address && <span className="small" role="alert" style={{ color: 'var(--critical)' }}>{errs.address} (in the location section)</span>}
              <div className="row wrap">
                <Button variant="accent" icon={Check} loading={busy} onClick={confirmAndSubmit}>Confirm and submit</Button>
                <Button icon={PencilLine} onClick={editDetails}>Edit details</Button>
                <Button variant="ghost" icon={RefreshCw} onClick={() => { setAi(null); setSimilar([]); }}>Start over</Button>
              </div>
            </section>
          )}

          {mode === 'form' && (
            <form className="card card-pad stack" onSubmit={submitForm} noValidate id="complaint-form">
              <div className="row wrap"><div className="eyebrow">What is the issue?</div><span className="spacer" />{languagePicker}</div>
              {ai && <div className="notice info"><Info aria-hidden /><span>Prefilled from the assistant’s draft. Edit anything that is wrong.</span></div>}
              <Field label="Title" htmlFor="title" error={errs.title} hint={`${form.title.length}/120`}>
                <input className="input" maxLength={120} placeholder="e.g. Deep pothole outside the bus stop on 11th Main" {...bind('title')} />
              </Field>
              <Field label="Category" htmlFor="category_id" error={errs.category_id} hint={selectedCat?.default_department_name ? `Usually handled by ${selectedCat.default_department_name}` : undefined}>
                <select className="select" {...bind('category_id')}>
                  <option value="">Select a category</option>
                  {meta?.categories.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </Field>
              {ai && selectedCat?.default_department_name && (
                <fieldset className="dept-confirm">
                  <legend className="label">Department</legend>
                  <label className="check"><input type="radio" name="dept2" checked={deptChoice === 'suggested'} onChange={() => setDeptChoice('suggested')} />Send to <b>{selectedCat.default_department_name}</b></label>
                  <label className="check"><input type="radio" name="dept2" checked={deptChoice !== 'suggested'} onChange={() => setDeptChoice('admin')} />Let the administrator decide</label>
                </fieldset>
              )}
              <Field label="Description" htmlFor="description" error={errs.description} hint="What did you see, since when, and who is affected?">
                <textarea className="textarea" maxLength={4000} rows={5} {...bind('description')} />
              </Field>
              <VoiceInput lang={language.speech} langLabel={language.label}
                onText={(p) => setForm((f) => ({ ...f, description: appendPhrase(f.description, p) }))}
                onDiscard={(ps) => setForm((f) => ({ ...f, description: removePhrases(f.description, ps) }))} />
              <Field label="District (optional)" htmlFor="district_id">
                <select className="select" {...bind('district_id')}>
                  <option value="">Not sure</option>
                  {meta?.districts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </Field>
            </form>
          )}

          <LocationSection address={form.address} setAddress={(v) => { setForm((f) => ({ ...f, address: v })); setErrs((e) => ({ ...e, address: undefined })); }} addressError={errs.address} pin={pin} setPin={setPin} />
          <section className="card card-pad stack">
            <div className="eyebrow">Evidence</div>
            <FileDrop files={files} onChange={setFiles} />
            {errs.files && <span className="small" role="alert" style={{ color: 'var(--critical)' }}>{errs.files}</span>}
          </section>
        </div>

        <aside className="stack" style={{ position: 'sticky', top: 80 }}>
          <SimilarReports items={similar} onConfirmed={(code, n) => setSimilar((l) => l.map((c) => (c.code === code ? { ...c, confirmations: n, confirmed_by_me: true } : c)))} />
          <section className="card card-pad stack">
            <h3>Before you submit</h3>
            <ul className="small muted" style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6 }}>
              <li>You get a unique complaint ID immediately.</li>
              <li>An administrator reviews it and assigns the department and priority.</li>
              <li>Your name, description and photos are visible only to you and officials. The title, category, status and location may be shown to other citizens so they can confirm the problem.</li>
            </ul>
            {busy && files.length > 0 && <div className="progress" aria-label="Upload progress"><i style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
            {mode === 'assist' && !d && <Button variant="accent" size="lg" icon={Sparkles} loading={busy} onClick={() => understand()}>Understand my complaint</Button>}
            {mode === 'form' && <Button type="submit" form="complaint-form" variant="accent" size="lg" loading={busy} icon={Check}>Submit complaint</Button>}
            {mode === 'assist' && d && <p className="small muted">Review the proposal on the left, then confirm.</p>}
          </section>
        </aside>
      </div>
    </div>
  );
}
